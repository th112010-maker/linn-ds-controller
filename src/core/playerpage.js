'use strict';
// 在瀏覽器裡開一個小視窗播放 YouTube 官方播放器，由控制器遙控。
// 用真正的瀏覽器，是因為 YouTube 對嵌在桌面程式裡的播放器常在四十秒左右停止供應影片。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { fail, t } = require('./i18n');

const DIR = path.join(__dirname, '../player');
const FILES = { '': ['index.html', 'text/html; charset=utf-8'], 'player.js': ['player.js', 'text/javascript; charset=utf-8'], 'player.css': ['player.css', 'text/css; charset=utf-8'] };
const CSP = "default-src 'none'; script-src 'self' https://www.youtube.com; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src https://www.youtube.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ID = /^[\w-]{11}$/;

/** 只接受認得的訊息，內容一律轉成預期的型別。 */
function readReport(text) {
  const m = JSON.parse(text);
  const number = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  const id = ID.test(m.id) ? m.id : '';
  switch (m.type) {
    case 'ready': case 'offline': return { type: m.type };
    case 'blocked': case 'covered': return { type: m.type, id };
    case 'time': return { type: 'time', id, seconds: number(m.seconds), duration: number(m.duration) };
    case 'state': return { type: 'state', id, state: Number(m.state), seconds: number(m.seconds), duration: number(m.duration) };
    case 'error': return { type: 'error', id, code: Number(m.code) || 0 };
    case 'list': return { type: 'list', list: String(m.list), ids: (Array.isArray(m.ids) ? m.ids : []).filter((x) => ID.test(x)).slice(0, 500) };
    default: return null;
  }
}

/** 事件：message（播放視窗回報的狀態；closed 表示視窗關閉）。 */
class PlayerPage extends EventEmitter {
  /** @param open 用瀏覽器開啟網址 */
  constructor({ open, port = 55191, openMs = 30000, lostMs = 2500, log = () => {} }) {
    super();
    Object.assign(this, { open, port, openMs, lostMs, log });
    this.page = null;
    this.ready = false;
  }

  /** 確定播放視窗已經開好；沒開就打開瀏覽器。 */
  async ensure() {
    if (this.page && this.ready) return;
    this.opening ??= this.#openPage().finally(() => { this.opening = null; });
    await this.opening;
  }

  async #openPage() {
    await this.#listen();
    const waiting = new Promise((resolve, reject) => {
      const done = (fn, v) => { clearTimeout(timer); this.off('message', hear); fn(v); };
      const timer = setTimeout(() => done(reject, fail('瀏覽器的播放視窗沒有回應，請確認它已經開啟')), this.openMs);
      const hear = (m) => {
        if (m.type === 'ready') done(resolve);
        else if (m.type === 'offline') done(reject, fail('連不到 YouTube，請檢查網路'));
        else if (m.type === 'closed') done(reject, fail('播放視窗已關閉'));
      };
      this.on('message', hear);
    });
    waiting.catch(() => {});
    if (!this.page) await this.open(this.url);
    await waiting;
  }

  send(message) {
    this.page?.write(`data: ${JSON.stringify(message)}\n\n`);
    if (message.cmd === 'quit') this.#drop(this.page);
  }

  #drop(page) {
    if (!page || this.page !== page) return;
    this.page = null;
    this.ready = false;
    page.end();
  }

  async stop() {
    this.send({ cmd: 'quit' });
    clearTimeout(this.lost);
    const { server } = this;
    this.server = null;
    if (!server) return;
    setTimeout(() => server.closeAllConnections(), 100).unref();
    await new Promise((r) => server.close(r));
  }

  async #listen() {
    if (this.server) return;
    const open = (port) => new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.#serve(req, res));
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(server); });
    });
    // 固定的埠讓瀏覽器把每次開啟視為同一個網站，記得「允許自動播放」等選擇。
    this.server = await open(this.port).catch(() => open(0));
    this.server.on('error', (e) => this.log(e.message));
    this.key = crypto.randomUUID();
    this.host = `localhost:${this.server.address().port}`;
    this.url = `http://${this.host}/${this.key}/`;
  }

  /** 只有本機連得到，而且網址含隨機字串、主機名稱要相符，其他網站無法冒用。 */
  #serve(req, res) {
    const [, key, name = ''] = req.url.split('?')[0].split('/');
    if (key !== this.key || req.headers.host !== this.host) { res.writeHead(404).end(); return; }
    if (req.method === 'POST' && name === 'report') { this.#report(req, res); return; }
    if (name === 'events') { this.#connect(req, res); return; }
    const file = FILES[name];
    if (req.method !== 'GET' || !file) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': file[1], 'Content-Security-Policy': CSP, 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(fs.readFileSync(path.join(DIR, file[0])));
  }

  #connect(req, res) {
    this.page?.end(`data: ${JSON.stringify({ cmd: 'quit' })}\n\n`); // 只留最新的視窗
    this.page = res;
    this.ready = false;
    this.last = 0;
    clearTimeout(this.lost);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const texts = { title: t('LINN DS 控制器'), keep: t('請讓這個視窗開著，播放由 LINN DS 控制器操作。'), blocked: t('瀏覽器擋下了自動播放。請按一下影片的播放鍵，之後就會自動接續。'), bye: t('播放已結束，可以關閉這個視窗。') };
    res.write(`data: ${JSON.stringify({ cmd: 'hello', texts })}\n\n`);
    res.on('error', () => {});
    res.on('close', () => {
      if (this.page !== res) return;
      this.page = null;
      this.ready = false;
      this.lost = setTimeout(() => { if (!this.page) this.emit('message', { type: 'closed' }); }, this.lostMs); // 重新整理會馬上回來
    });
  }

  #report(req, res) {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204).end();
      let m;
      let n;
      try { m = readReport(body); n = Number(JSON.parse(body).n); } catch { return; }
      if (!m || !this.page || !(n > this.last)) return; // 重送的不重複處理
      this.last = n;
      if (m.type === 'ready') this.ready = true;
      this.emit('message', m);
    });
  }
}

module.exports = { PlayerPage };
