'use strict';
// 自動更新：用本機的模擬伺服器扮演 GitHub，不會連到網路。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Updater, compareVersions, pickAsset } = require('../src/core/updater');

const FILE = Buffer.from('MZ fake installer '.repeat(5000));
const SHA = crypto.createHash('sha256').update(FILE).digest('hex');

async function fakeGitHub(release) {
  const server = http.createServer((req, res) => {
    if (req.url === '/latest') {
      if (!release) { res.writeHead(404); return res.end('{}'); }
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(typeof release === 'function' ? release(server.address().port) : release));
    }
    if (req.url === '/dl/app.exe') return res.end(FILE);
    if (req.url === '/redirect') { res.writeHead(302, { Location: `http://127.0.0.1:${server.address().port}/dl/app.exe` }); return res.end(); }
    res.writeHead(404); return res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = { api: `${base}/latest`, hosts: [`127.0.0.1:${server.address().port}`], page: `${base}/releases/`, http: true };
  return { server, base, config };
}

const release = (base, { version = '3.2.0', digest = `sha256:${SHA}`, url = `${base}/dl/app.exe` } = {}) => ({
  tag_name: `v${version}`, html_url: `${base}/releases/tag/v${version}`,
  assets: [{ name: `LINN-DS-Controller-${version}-win-x64.exe`, size: FILE.length, digest, browser_download_url: url }, { name: 'x.zip', size: 1, browser_download_url: `${base}/x.zip` }],
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'linn-update-'));

test('版本比較與選擇安裝檔', () => {
  assert.ok(compareVersions('3.1.1', '3.1.0') > 0);
  assert.ok(compareVersions('v3.10.0', '3.9.9') > 0);
  assert.equal(compareVersions('3.1.0', 'v3.1.0'), 0);
  assert.ok(compareVersions('3.0.9', '3.1.0') < 0);
  const r = release('https://github.com');
  assert.equal(pickAsset(r, 'win32', 'x64').name, 'LINN-DS-Controller-3.2.0-win-x64.exe');
  assert.equal(pickAsset(r, 'darwin', 'arm64'), null);
  assert.equal(pickAsset(r, 'win32', 'arm64'), null);
});

test('檢查更新：有新版、已是最新、找不到發布', async () => {
  let g = await fakeGitHub((port) => release(`http://127.0.0.1:${port}`));
  try {
    const u = new Updater({ version: '3.1.1', dir: tmp(), config: g.config, platform: 'win32', arch: 'x64' });
    const s = await u.check();
    assert.equal(s.status, 'available');
    assert.equal(s.version, '3.2.0');
    assert.equal(s.installable, true);
    assert.equal(s.size, FILE.length);
    assert.equal(s.page, `${g.base}/releases/tag/v3.2.0`);
    const mac = new Updater({ version: '3.1.1', dir: tmp(), config: g.config, platform: 'darwin', arch: 'arm64' });
    assert.equal((await mac.check()).installable, false, '其他系統只能到 GitHub 下載');
    const same = new Updater({ version: '3.2.0', dir: tmp(), config: g.config, platform: 'win32', arch: 'x64' });
    assert.equal((await same.check()).status, 'none');
  } finally { g.server.close(); }
  g = await fakeGitHub(null);
  try {
    const u = new Updater({ version: '3.1.1', dir: tmp(), config: g.config });
    const s = await u.check();
    assert.equal(s.status, 'error');
    assert.match(s.error, /找不到發布的版本/);
  } finally { g.server.close(); }
});

test('下載：SHA-256 相符才算完成，轉址也可以', async () => {
  for (const pathname of ['/dl/app.exe', '/redirect']) {
    const g = await fakeGitHub((port) => release(`http://127.0.0.1:${port}`, { url: `http://127.0.0.1:${port}${pathname}` }));
    try {
      const dir = tmp();
      const u = new Updater({ version: '3.1.1', dir, config: g.config, platform: 'win32', arch: 'x64' });
      const seen = [];
      u.on('change', (s) => seen.push(s.status));
      await u.check();
      const s = await u.download();
      assert.equal(s.status, 'ready');
      assert.ok(seen.includes('downloading'));
      assert.deepEqual(fs.readFileSync(u.file), FILE);
      assert.deepEqual(fs.readdirSync(dir), ['LINN-DS-Controller-3.2.0-win-x64.exe'], '不留下暫存檔');
    } finally { g.server.close(); }
  }
});

test('下載：檔案不符、沒有 SHA-256 或網址不在允許的主機，都不會留下安裝檔', async () => {
  const cases = [
    [{ digest: `sha256:${'0'.repeat(64)}` }, /不符/],
    [{ digest: '' }, /SHA-256/],
    [{ url: 'http://example.invalid/app.exe' }, /不允許/],
  ];
  for (const [opts, error] of cases) {
    const g = await fakeGitHub((port) => release(`http://127.0.0.1:${port}`, opts));
    try {
      const dir = tmp();
      const u = new Updater({ version: '3.1.1', dir, config: g.config, platform: 'win32', arch: 'x64' });
      await u.check();
      await assert.rejects(u.download(), error);
      assert.equal(u.state.status, 'available', '還可以再試一次');
      assert.equal(u.file, undefined);
      assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
    } finally { g.server.close(); }
  }
});

test('正式的設定只接受 GitHub 的 https 網址', async () => {
  const u = new Updater({ version: '3.1.1', dir: tmp(), platform: 'win32', arch: 'x64' });
  u.state = { status: 'available', version: '3.2.0' };
  u.release = release('http://github.com');
  await assert.rejects(u.download(), /不允許/, '不接受非加密的網址');
  u.release = release('https://example.com');
  await assert.rejects(u.download(), /不允許/, '不接受其他網站');
});
