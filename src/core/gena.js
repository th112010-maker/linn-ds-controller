'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { request } = require('./http');
const xml = require('./xml');
const { fail } = require('./i18n');

const MAX_BODY = 8 * 1024 * 1024;

/** 接收 UPnP 事件(GENA NOTIFY)的小型 HTTP 伺服器。每個訂閱使用隨機路徑，其他路徑一律 404。 */
class EventServer {
  constructor() {
    this.subs = new Map();
    this.server = http.createServer((req, res) => this.#handle(req, res));
    this.server.on('clientError', (_e, socket) => socket.destroy());
    this.port = 0;
  }

  async start(port = 0) {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '0.0.0.0', () => { this.server.off('error', reject); resolve(); });
    });
    this.port = this.server.address().port;
  }

  stop() { this.server.closeAllConnections?.(); this.server.close(); }

  #handle(req, res) {
    const sub = this.subs.get(req.url.slice(1));
    if (req.method !== 'NOTIFY' || !sub) { res.writeHead(404, { Connection: 'close' }).end(); req.resume(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      res.writeHead(200, { Connection: 'close' }).end();
      const props = {};
      for (const p of xml.findAll(xml.parse(Buffer.concat(chunks).toString('utf8')), 'property')) {
        for (const v of p.children) props[v.name] = v.text;
      }
      sub.deliver(props, Number(req.headers.seq));
    });
  }

  subscribe(service, localAddress, onEvent, onLost) {
    return new Subscription(this, service, localAddress, onEvent, onLost);
  }
}

class Subscription {
  constructor(server, service, localAddress, onEvent, onLost) {
    Object.assign(this, { server, service, localAddress, onEvent, onLost });
    this.token = crypto.randomBytes(16).toString('hex');
    this.sid = null;
    this.received = false;
    this.closed = false;
    this.expected = 0;
    server.subs.set(this.token, this);
  }

  async open() {
    const res = await request(this.service.eventSubURL, {
      method: 'SUBSCRIBE',
      headers: { CALLBACK: `<http://${this.localAddress}:${this.server.port}/${this.token}>`, NT: 'upnp:event', TIMEOUT: 'Second-300' },
    });
    if (res.status !== 200 || !res.headers.sid) {
      this.#drop();
      throw Object.assign(fail('訂閱 {0} 失敗：HTTP {1}', this.service.name, res.status), { status: res.status });
    }
    this.sid = res.headers.sid;
    if (this.closed) { this.#unsubscribe(); return; }
    this.#scheduleRenew(res.headers.timeout);
  }

  #scheduleRenew(header) {
    const seconds = Number(/Second-(\d+)/i.exec(header || '')?.[1]) || 300;
    this.timer = setTimeout(() => this.#renew(), Math.max(15, seconds / 2) * 1000);
    this.timer.unref?.();
  }

  async #renew() {
    if (this.closed) return;
    try {
      const res = await request(this.service.eventSubURL, { method: 'SUBSCRIBE', headers: { SID: this.sid, TIMEOUT: 'Second-300' } });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      this.#scheduleRenew(res.headers.timeout);
    } catch (e) {
      this.#lose(e);
    }
  }

  deliver(props, seq) {
    if (this.closed) return;
    if (Number.isFinite(seq)) {
      if (seq !== 0 && this.received && seq !== this.expected) { this.#lose(fail('事件遺漏')); return; }
      this.expected = seq + 1;
    }
    this.received = true;
    this.onEvent(props);
  }

  #lose(e) { if (!this.closed) { this.close(); this.onLost?.(e); } }
  #drop() { this.closed = true; clearTimeout(this.timer); this.server.subs.delete(this.token); }
  #unsubscribe() {
    return request(this.service.eventSubURL, { method: 'UNSUBSCRIBE', headers: { SID: this.sid }, timeout: 1500 }).catch(() => {});
  }

  /** 取消訂閱並釋放裝置端資源。 */
  close() {
    if (this.closed) return Promise.resolve();
    this.#drop();
    return this.sid ? this.#unsubscribe() : Promise.resolve();
  }
}

module.exports = { EventServer };
