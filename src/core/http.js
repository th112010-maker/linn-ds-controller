'use strict';
const http = require('node:http');
const { fail } = require('./i18n');

const timeoutError = () => Object.assign(fail('裝置沒有回應（逾時）'), { code: 'ETIMEDOUT' });

/**
 * 單次 HTTP 請求。回傳中的 localAddress 是連往該裝置所用的本機 IP（多網卡 / 跨網段時用來組事件回呼網址）。
 *
 * 連線封包偶爾會遺失，系統要等好幾秒才會重送。因此連線階段超過 connectTimeout 就放棄並重新連線；
 * 這時要求還沒送出，重試不會讓指令重複執行。連上之後一律不重試。
 */
async function request(url, { timeout = 5000, connectTimeout = 1000, ...options } = {}) {
  const target = new URL(url);
  if (target.protocol !== 'http:') throw fail('不支援的網址：{0}', url);
  const deadline = Date.now() + timeout;
  for (;;) {
    const left = deadline - Date.now();
    try {
      return await attempt(target, { ...options, timeout: left, connectTimeout: Math.min(connectTimeout, left) });
    } catch (e) {
      if (!e.notConnected || e.code !== 'ETIMEDOUT' || deadline - Date.now() < 50) throw e;
    }
  }
}

function attempt(target, { method = 'GET', headers = {}, body, timeout, connectTimeout, maxBytes = 16 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(body, 'utf8');
    const req = http.request(target, {
      method,
      agent: false,
      headers: { ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) },
    });
    let connected = false;
    let localAddress = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(total);
      clearTimeout(connecting);
      fn(value);
    };
    const abort = (e) => { finish(reject, Object.assign(e, { notConnected: !connected })); req.destroy(); };
    const total = setTimeout(() => abort(timeoutError()), timeout);
    const connecting = setTimeout(() => abort(timeoutError()), connectTimeout);
    req.on('socket', (s) => s.once('connect', () => {
      connected = true;
      clearTimeout(connecting);
      localAddress = (s.localAddress || '').replace(/^::ffff:/, '');
    }));
    req.on('error', abort);
    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) abort(fail('裝置回應過大'));
        else chunks.push(c);
      });
      res.on('error', abort);
      res.on('end', () => finish(resolve, {
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), localAddress,
      }));
    });
    req.end(payload);
  });
}

module.exports = { request };
