'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Settings } = require('../src/core/settings');
const { Controller } = require('../src/core/controller');
const { parseYouTube, parseMany, lookup, lookupMany, normalizeAlbums } = require('../src/core/youtube');
const { PlayerPage } = require('../src/core/playerpage');
const { isInside, readMedia } = require('../src/main/site');
const { MockDS } = require('./mock/mock-ds');

const until = async (fn, what, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) assert.fail(`逾時：${what}`);
    await new Promise((r) => setTimeout(r, 30));
  }
};

async function setup(t, configs = [{}], cast = {}, options = { castMode: 'radio' }) {
  const ds = [];
  for (const [i, c] of configs.entries()) ds.push(await new MockDS({ id: `0${i + 1}`, ...c }).start());
  const store = new Settings();
  store.update({ scanRanges: [], scanOnStart: false, castPort: 56000 + Math.floor(Math.random() * 4000), ...options });
  const c = new Controller(store, { multicast: false, deviceOptions: { tickMs: 250, retryMs: 400, eventGraceMs: 600 }, casterOptions: { connectMs: 1500, lostMs: 400, ...cast } });
  c.wakeMs = 50;
  await c.start();
  for (const d of ds) await c.addLocation(d.location, { force: true });
  await until(() => ds.every((d) => c.snapshot(d.udn).online), '播放器連線');
  const tone = Buffer.alloc(5760);
  for (let i = 0; i < tone.length; i += 3) tone.writeIntLE((i % 6 ? 9000 : -9000) * 256, i, 3);
  const feed = setInterval(() => c.caster.push(tone), 20);
  t.after(async () => { clearInterval(feed); await c.stop(); await Promise.all(ds.map((d) => d.stop())); });
  return { c, ds };
}
const actions = (d) => d.calls.filter((x) => /^(Set|Play|Stop|Delete|Insert|Seek)/.test(x.action)).map((x) => `${x.service}.${x.action}`);

test('電腦的聲音：播放器真的收到聲音，停止後回到原本的音源與電台，佇列不變', async (t) => {
  const { c, ds: [d] } = await setup(t);
  d.set({ radioId: 2, state: 'Playing' });
  const queue = d.tracks.map((x) => x.id).join();
  await c.castStart(d.udn);
  assert.deepEqual(c.caster.state, { mode: 'radio', udn: d.udn, connected: true });
  await until(() => d.heard?.loud === 9000 && d.heard.bytes > 40000, '收到聲音');
  assert.equal(d.heard.type, 'audio/wav');
  const h = d.heard.head;
  assert.equal(h.toString('latin1', 0, 4) + h.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.deepEqual([h.readUInt32LE(4), h.readUInt16LE(20), h.readUInt16LE(22), h.readUInt32LE(24), h.readUInt16LE(34)], [0, 1, 2, 48000, 24], '長度 0 代表連續串流');
  assert.match(d.s.channel.uri, new RegExp(`:${c.settings.get('castPort')}/`), '使用設定的連接埠');
  assert.equal(d.s.source, 1);
  await c.caster.stop();
  assert.equal(c.caster.state, null);
  assert.deepEqual([d.s.source, d.s.radioId, d.s.channel, d.tracks.map((x) => x.id).join()], [0, 2, null, queue]);
  assert.equal(c.caster.server, null, '停止後不再開放連接埠');
});

test('電腦的聲音：只有選取的播放器、正確的網址才聽得到', async (t) => {
  const { c, ds: [d] } = await setup(t);
  await c.castStart(d.udn);
  const get = (url, localAddress) => new Promise((resolve) => { http.get(url, { agent: false, localAddress }, (r) => { resolve(r.statusCode); r.destroy(); }); });
  const { uri } = d.s.channel;
  assert.equal(await get(uri.replace(/\/[^/]+\/pc/, '/guess/pc'), '127.0.0.1'), 404);
  assert.equal(await get(uri, '127.0.0.2'), 404, '別的裝置');
  assert.equal(await get(uri, '127.0.0.1'), 200);
});

test('電腦的聲音：被防火牆擋住時說明原因，並把播放器還原', async (t) => {
  const { c, ds: [d] } = await setup(t, [{ stream: false }], { connectMs: 800 });
  d.set({ radioId: 2 });
  await assert.rejects(c.castStart(d.udn), (e) => e.code === 'CAST_BLOCKED' && /客廳.*防火牆/.test(e.message));
  assert.deepEqual([c.caster.state, d.s.source, d.s.radioId, d.s.channel], [null, 0, 2, null]);
});

test('電腦的聲音：待機中會喚醒並調回音量；沒成功就回到待機', async (t) => {
  const { c, ds: [a, b] } = await setup(t, [{}, { room: '書房', stream: false }], { connectMs: 800 });
  for (const d of [a, b]) d.set({ standby: true, volume: 31 });
  await until(() => c.snapshot(a.udn).standby && c.snapshot(b.udn).standby, '待機');
  await c.castStart(a.udn);
  assert.equal(a.s.standby, false);
  assert.ok(a.calls.some((x) => x.action === 'SetVolume' && x.args.Value === '31'));
  await assert.rejects(c.castStart(b.udn));
  assert.equal(b.s.standby, true);
  assert.equal(c.caster.state, null);
});

test('電腦的聲音：在別處改播別的音源就結束傳送，不搶回來', async (t) => {
  const { c, ds: [d] } = await setup(t);
  await c.castStart(d.udn);
  await c.command(d.udn, 'playTrack', [d.tracks[1].id]);
  const count = actions(d).length;
  await until(() => !c.caster.state, '結束傳送');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(actions(d).slice(count), [], '沒有再下任何指令');
  assert.deepEqual([d.s.source, d.s.state], [0, 'Playing']);
});

test('電腦的聲音：別處改播後再傳送一次，停止時仍還原最初的電台', async (t) => {
  const { c, ds: [d] } = await setup(t);
  d.set({ radioId: 2 });
  await c.castStart(d.udn);
  await c.command(d.udn, 'playTrack', [d.tracks[1].id]);
  await until(() => !c.caster.state, '結束傳送');
  await c.castStart(d.udn);
  await c.caster.stop();
  assert.deepEqual([d.s.source, d.s.radioId, d.s.channel], [0, 2, null]);
});

test('電腦的聲音：換播放器時，先還原前一台；中途取消也會還原', async (t) => {
  const { c, ds: [a, b] } = await setup(t, [{}, { room: '書房', stream: false }], { connectMs: 5000 });
  await c.castStart(a.udn);
  const second = assert.rejects(c.castStart(b.udn), /已停止/);
  await until(() => b.s.channel, '第二台開始連線');
  assert.deepEqual([a.s.source, a.s.channel], [0, null]);
  await c.caster.stop();
  await second;
  assert.deepEqual([b.s.source, b.s.channel], [0, null]);
});

test('YouTube 網址', () => {
  const v = { video: 'M7lc1UVf-VE' };
  for (const s of ['https://www.youtube.com/watch?v=M7lc1UVf-VE&list=PLabcdefghijkl&index=2', 'youtu.be/M7lc1UVf-VE?si=x', 'https://m.youtube.com/shorts/M7lc1UVf-VE', 'https://music.youtube.com/watch?v=M7lc1UVf-VE', 'https://www.youtube.com/live/M7lc1UVf-VE', 'M7lc1UVf-VE']) assert.deepEqual(parseYouTube(s), v, s);
  assert.deepEqual(parseYouTube('https://www.youtube.com/playlist?list=PLBCF2DAC6FFB574DE'), { list: 'PLBCF2DAC6FFB574DE' });
  for (const s of ['https://youtube.com.evil.example/watch?v=M7lc1UVf-VE', 'https://vimeo.com/1', 'javascript:alert(1)', 'https://www.youtube.com/', 'hello']) assert.equal(parseYouTube(s), null, s);
  assert.equal(parseMany('youtu.be/M7lc1UVf-VE\n https://youtu.be/aaaaaaaaaaa').length, 2);
  assert.throws(() => parseMany('  '), /請貼上/);
  assert.throws(() => parseMany('youtu.be/M7lc1UVf-VE http://x.y'), /「http:\/\/x\.y」不是/);
});

test('YouTube 標題：私人、找不到與略過無法播放的影片', async () => {
  const fake = (status, body = {}) => ({ fetch: async () => ({ status, ok: status === 200, json: async () => body }) });
  assert.deepEqual(await lookup({ video: 'M7lc1UVf-VE' }, fake(200, { title: ' 歌\n名 ', author_name: '歌手 - Topic' })), { id: 'M7lc1UVf-VE', title: '歌 名', author: '歌手' });
  await assert.rejects(lookup({ video: 'M7lc1UVf-VE' }, fake(401)), /不允許/);
  await assert.rejects(lookup({ list: 'PLBCF2DAC6FFB574DE' }, fake(403)), /私人/);
  await assert.rejects(lookup({ video: 'M7lc1UVf-VE' }, { fetch: async () => { throw new Error('offline'); } }), /連不到 YouTube/);
  const mixed = { fetch: async (url) => (url.includes('bbbb') ? { status: 404 } : { status: 200, ok: true, json: async () => ({ title: 'x' }) }) };
  const r = await lookupMany(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'aaaaaaaaaaa', 'bad'], mixed);
  assert.deepEqual([r.items.map((x) => x.id), r.skipped], [['aaaaaaaaaaa'], 1]);
});

test('合輯：保存、驗證、去除重複，損壞的只略過該項', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const s = new Settings(file);
  const item = { id: 'M7lc1UVf-VE', title: '歌', author: '人', extra: 1 };
  s.update({ albums: [{ name: ' 上班 ', items: [item, item, { id: 'bad' }] }] });
  const [a] = s.get('albums');
  assert.deepEqual([a.name, a.items], ['上班', [{ id: 'M7lc1UVf-VE', title: '歌', author: '人' }]]);
  assert.equal('albums' in s.public(), false, '設定視窗不需要合輯');
  assert.throws(() => normalizeAlbums([{ name: ' ' }]), /請輸入合輯名稱/);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.albums.push({ name: '' }, null);
  fs.writeFileSync(file, JSON.stringify(raw));
  assert.deepEqual(new Settings(file).get('albums'), [a]);
});

/** 假裝是瀏覽器：連上事件串流並可以回報。 */
function browse(url, port, headers = {}) {
  const got = [];
  const at = { hostname: '127.0.0.1', port, agent: false };
  const { host, pathname } = new URL(url);
  const req = http.get({ ...at, path: `${pathname}events`, headers: { Host: host, ...headers } }, (res) => {
    got.status = res.statusCode;
    res.setEncoding('utf8').on('data', (s) => { for (const m of s.matchAll(/data: (.*)\n/g)) got.push(JSON.parse(m[1])); }).on('error', () => {}).on('end', () => { got.ended = true; });
  });
  req.on('error', () => {});
  let n = 0;
  const post = (body, h = { Host: host }) => new Promise((r) => { http.request({ ...at, method: 'POST', path: `${pathname}report`, headers: h }, (res) => { res.resume(); r(res.statusCode); }).end(JSON.stringify({ n: ++n, ...body })); });
  return { got, post, close: () => req.destroy() };
}

test('播放視窗：需要時才開啟，指令送得到，回報會檢查，關閉會通知', async (t) => {
  const opened = [];
  let tab;
  const page = new PlayerPage({ port: 0, openMs: 3000, lostMs: 100, open: async (url) => { opened.push(url); tab = browse(url, page.server.address().port); await until(() => tab.got.length, '連上'); await tab.post({ type: 'ready' }); } });
  t.after(() => page.stop());
  const heard = [];
  page.on('message', (m) => heard.push(m));
  await Promise.all([page.ensure(), page.ensure()]);
  await page.ensure();
  assert.equal(opened.length, 1, '只開一個視窗');
  assert.equal(tab.got[0].cmd, 'hello');
  page.send({ cmd: 'load', id: 'M7lc1UVf-VE', seconds: 3 });
  await until(() => tab.got.some((m) => m.cmd === 'load' && m.seconds === 3), '收到指令');
  await tab.post({ type: 'time', id: '<b>', seconds: 'x', duration: -1, extra: 1 });
  await tab.post({ type: 'evil' });
  await tab.post({ n: 2, type: 'time', id: 'M7lc1UVf-VE' }); // 重送的
  assert.deepEqual(heard.slice(1), [{ type: 'time', id: '', seconds: 0, duration: 0 }]);
  tab.close();
  await until(() => heard.at(-1).type === 'closed', '視窗關閉');
  await page.ensure();
  assert.equal(opened.length, 2, '關掉後會重新開啟');
  page.send({ cmd: 'quit' });
  await until(() => tab.got.ended, '結束後斷線');
  assert.equal(heard.filter((m) => m.type === 'closed').length, 1, '自己結束的不算被關掉');
});

test('播放視窗：其他網站、猜測的網址都連不上；開不起來會說明', async (t) => {
  const page = new PlayerPage({ port: 0, openMs: 200, open: async () => {} });
  t.after(() => page.stop());
  await assert.rejects(page.ensure(), /沒有回應/);
  const { port } = page.server.address();
  assert.equal(page.server.address().address, '127.0.0.1');
  const wrong = browse(page.url, port, { Host: 'evil.example' });
  const guess = browse(`http://${page.host}/guess/`, port);
  await until(() => wrong.got.status && guess.got.status, '回應');
  assert.deepEqual([wrong.got.status, guess.got.status], [404, 404]);
});

test('程式內的網站：只留 YouTube 與 Google 登入頁，其他連結不在裡面開', () => {
  for (const url of ['https://music.youtube.com/', 'https://www.youtube.com/watch?v=x', 'https://accounts.google.com/v3/signin', 'https://accounts.google.com.tw/x', 'https://accounts.google.co.jp/x', 'https://accounts.youtube.com/accounts/SetSID', 'https://consent.youtube.com/m']) assert.ok(isInside(url), url);
  for (const url of ['http://www.youtube.com/', 'https://www.youtube.com.evil.test/', 'https://accounts.google.com.evil.test/', 'https://accounts.google.evil/', 'https://evil.test/?https://www.youtube.com', 'https://www.youtube.com@evil.test/', 'https://mail.google.com/', 'file:///c:/x', 'javascript:1', '']) assert.ok(!isInside(url), url);
});

test('程式內的網站：網頁回報的播放狀態一律轉成預期的型別', () => {
  assert.equal(readMedia(null), null);
  assert.equal(readMedia('x'), null);
  assert.deepEqual(readMedia({ title: 'A', artist: 'B', album: '', art: 'https://i.ytimg.com/a.jpg', status: 'Playing', seconds: 3, duration: 9 }), { title: 'A', artist: 'B', album: '', art: 'https://i.ytimg.com/a.jpg', status: 'Playing', seconds: 3, duration: 9, volume: 1, quiet: false });
  assert.deepEqual([readMedia({ volume: 0.6, quiet: true }), readMedia({ volume: 7, quiet: 'yes' })].map((m) => [m.volume, m.quiet]), [[0.6, true], [1, false]]);
  assert.deepEqual(readMedia({ title: { a: 1 }, art: 'file:///c:/x', status: '<b>', seconds: -1, duration: Infinity }), { title: '[object Object]', artist: '', album: '', art: '', status: 'Paused', seconds: 0, duration: 0, volume: 1, quiet: false });
  assert.equal(readMedia({ title: 'x'.repeat(999) }).title.length, 300);
});
