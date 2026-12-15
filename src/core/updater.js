'use strict';
// 檢查 GitHub 上有沒有新版本；Windows 可以下載安裝檔，比對 GitHub 提供的 SHA-256 相符後才交給主程序安裝。
// 只向 GitHub 查詢公開的發布資訊，不傳送使用者的任何資料。
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fail, msg } = require('./i18n');

const REPO = 'th112010-maker/linn-ds-controller';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE = `https://github.com/${REPO}/releases/`;
// 安裝檔的下載網址會轉到這些主機；最後還是以 SHA-256 判斷檔案是否正確。
const HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
/** 查詢的位置。只有自動測試會改成本機的模擬伺服器（http 允許非加密連線）。 */
const config = { api: API, hosts: HOSTS, page: PAGE, http: false };

/** 比較 x.y.z 版本號；a 較新回傳正數。 */
function compareVersions(a, b) {
  const parse = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => Number(n) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** 這個平台能自動安裝的檔案；目前只有 Windows 64 位元的安裝檔。 */
function pickAsset(release, platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || arch !== 'x64') return null;
  return (release.assets || []).find((a) => /-win-x64\.exe$/.test(a.name) && a.state !== 'starter') || null;
}

class Updater extends EventEmitter {
  /**
   * @param o.version 目前的版本
   * @param o.dir 下載安裝檔的資料夾
   * @param o.config 查詢的位置，省略就用上面的 config
   */
  constructor({ version, dir, config: own, platform = process.platform, arch = process.arch }) {
    super();
    Object.assign(this, { version, dir, own, platform, arch });
    this.state = { status: 'idle' };
    this.release = null;
  }

  get #config() { return this.own || config; }

  #allowed(url) { const c = this.#config; return c.hosts.includes(url.host) && (url.protocol === 'https:' || (c.http && url.protocol === 'http:')); }

  #set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('change', this.state);
  }

  /** 查詢最新版本。回傳目前狀態：none 已是最新、available 有新版。 */
  async check() {
    if (['downloading', 'ready'].includes(this.state.status)) return this.state;
    this.#set({ status: 'checking', error: '' });
    try {
      const res = await fetch(this.#config.api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': `LINN-DS-Controller/${this.version}` }, signal: AbortSignal.timeout(15000) });
      if (res.status === 404) throw fail('GitHub 上找不到發布的版本');
      if (!res.ok) throw fail('GitHub 回應 {0}', res.status);
      const release = await res.json();
      const version = String(release.tag_name || '').replace(/^v/, '');
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw fail('GitHub 回應 {0}', 'tag');
      if (compareVersions(version, this.version) <= 0) { this.release = null; this.#set({ status: 'none', version: '' }); return this.state; }
      this.release = release;
      const asset = pickAsset(release, this.platform, this.arch);
      const page = String(release.html_url || '');
      const home = this.#config.page;
      this.#set({ status: 'available', version, size: asset?.size || 0, installable: Boolean(asset), page: page.startsWith(home) ? page : home });
    } catch (e) {
      this.#set({ status: 'error', error: e.message });
    }
    return this.state;
  }

  /** 下載安裝檔並比對 SHA-256。成功後狀態是 ready，file 是安裝檔的路徑。 */
  async download() {
    if (this.state.status === 'ready') return this.state;
    if (this.state.status !== 'available' || !this.release) throw fail('沒有可以下載的新版本');
    const asset = pickAsset(this.release, this.platform, this.arch);
    if (!asset) throw fail('這個版本沒有 Windows 安裝檔');
    const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '')?.[1]?.toLowerCase();
    if (!digest) throw fail('GitHub 沒有提供這個檔案的 SHA-256，無法確認檔案正確，所以不下載');
    const version = this.state.version;
    const file = path.join(this.dir, path.basename(asset.name));
    const part = `${file}.part`;
    this.#set({ status: 'downloading', progress: 0, error: '' });
    try {
      const url = new URL(asset.browser_download_url);
      if (!this.#allowed(url)) throw fail('不允許的下載網址');
      const res = await fetch(url, { headers: { 'User-Agent': `LINN-DS-Controller/${this.version}` }, signal: AbortSignal.timeout(30 * 60000) });
      if (!res.ok) throw fail('GitHub 回應 {0}', res.status);
      const final = new URL(res.url || url);
      if (!this.#allowed(final)) throw fail('不允許的下載網址');
      fs.mkdirSync(this.dir, { recursive: true });
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(part);
      const total = asset.size || Number(res.headers.get('content-length')) || 0;
      let got = 0;
      let shown = -1;
      try {
        for await (const chunk of res.body) {
          hash.update(chunk);
          got += chunk.length;
          if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
          const pct = total ? Math.floor((got / total) * 100) : 0;
          if (pct !== shown) { shown = pct; this.#set({ progress: pct }); }
        }
      } finally {
        await new Promise((r) => out.end(r));
      }
      if (hash.digest('hex') !== digest) { fs.rmSync(part, { force: true }); throw fail('下載的檔案和 GitHub 上的不符，已刪除'); }
      fs.renameSync(part, file);
      this.file = file;
      this.#set({ status: 'ready', version, progress: 100 });
    } catch (e) {
      fs.rmSync(part, { force: true });
      this.#set({ status: 'available', version, progress: 0, error: String(msg('無法下載新版本：{0}', e.message)) });
      throw e;
    }
    return this.state;
  }
}

module.exports = { Updater, compareVersions, pickAsset, config };
