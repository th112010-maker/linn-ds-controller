'use strict';
const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { request } = require('./http');
const { fail } = require('./i18n');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const TARGETS = [
  ...[1, 2, 3, 4].map((v) => `urn:av-openhome-org:service:Product:${v}`),
  'urn:linn-co-uk:device:Source:1',
  'urn:schemas-upnp-org:device:MediaServer:1',
];

const LINN_PORT = 55178;
const LPEC_PORT = 23;
// 跨網段時 SSDP 多播到不了，音樂伺服器改以常見的固定描述檔位址尋找。
const SERVER_PROBES = [
  { port: 50001, path: '/desc/device.xml' }, // Synology Media Server
  { port: 8200, path: '/rootDesc.xml' }, // MiniDLNA / ReadyMedia
  { port: 9000, path: '/dev0/desc.xml' }, // Twonky
  { port: 26125, path: '/DeviceDescription.xml' }, // Asset UPnP
  { port: 32469, path: '/DeviceDescription.xml' }, // Plex
];

const searchMessage = (host, st, mx) => Buffer.from(
  `M-SEARCH * HTTP/1.1\r\nHOST: ${host}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: ${mx}\r\nST: ${st}\r\n\r\n`,
);

function parseSsdp(buf) {
  const [first, ...lines] = buf.toString('utf8').split(/\r?\n/);
  const headers = {};
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { first, headers };
}

function tcpOpen(host, port, timeout) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { clearTimeout(t); s.destroy(); resolve(v); };
    const t = setTimeout(() => done(false), timeout);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** 透過 LPEC(TCP 23)讀取 LINN 連線時主動送出的 ALIVE 訊息，取得各子裝置的 UDN。只讀不寫，讀完即斷線。 */
function readLpecDevices(host, { port = LPEC_PORT, timeout = 2500 } = {}) {
  return new Promise((resolve) => {
    let text = '';
    let quiet;
    const s = net.connect({ host, port });
    const done = () => {
      clearTimeout(limit);
      clearTimeout(quiet);
      s.destroy();
      resolve([...text.matchAll(/^ALIVE\s+(\S+)\s+(\S+)/gm)].map((m) => ({ name: m[1], udn: m[2].replace(/^uuid:/i, '') })));
    };
    const limit = setTimeout(done, timeout);
    s.on('data', (d) => {
      text = (text + d.toString('latin1')).slice(0, 8192);
      clearTimeout(quiet);
      quiet = setTimeout(done, 400);
    });
    s.on('error', done);
    s.on('close', done);
  });
}

/** 找出某台 LINN 的裝置描述檔網址。 */
async function locateLinn(host, { port = LINN_PORT, lpecPort = LPEC_PORT } = {}) {
  const exists = async (url) => {
    try { return (await request(url, { timeout: 4000 })).status === 200; } catch { return false; }
  };
  const subs = (await readLpecDevices(host, { port: lpecPort })).filter((d) => d.name !== 'MediaRenderer');
  const found = [];
  for (const { udn } of subs) {
    const url = `http://${host}:${port}/${udn}/Upnp/device.xml`;
    if (await exists(url)) found.push(url);
  }
  if (!found.length) {
    const legacy = `http://${host}:${port}/Ds/device.xml`; // 較舊的韌體
    if (await exists(legacy)) found.push(legacy);
  }
  return found;
}

class Discovery extends EventEmitter {
  constructor({ log = () => {} } = {}) {
    super();
    this.log = log;
    this.sockets = new Map();
    this.listener = null;
  }

  /** 開始聆聽 SSDP 公告，並在所有網卡上搜尋。 */
  start() {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', (e) => { this.log(`SSDP 聆聽停用：${e.message}`); try { s.close(); } catch {} this.listener = null; });
    s.on('message', (m) => this.#onMessage(m));
    s.bind(SSDP_PORT, () => {
      this.listener = s;
      for (const { address } of this.#interfaces()) try { s.addMembership(SSDP_ADDR, address); } catch {}
    });
    this.search();
  }

  stop() {
    for (const s of this.sockets.values()) try { s.close(); } catch {}
    this.sockets.clear();
    try { this.listener?.close(); } catch {}
    this.listener = null;
  }

  #interfaces() {
    return Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal);
  }

  #onMessage(buf) {
    const { first, headers } = parseSsdp(buf);
    if (/^M-SEARCH/i.test(first)) return;
    const kind = `${headers.nt || ''} ${headers.st || ''} ${headers.usn || ''}`;
    if (!/av-openhome-org|linn-co-uk|MediaServer|ContentDirectory/i.test(kind)) return;
    const udn = /uuid:([^:\s]+)/i.exec(headers.usn || '')?.[1];
    if (/byebye/i.test(headers.nts || '')) {
      if (udn) this.emit('byebye', udn);
    } else if (/^http:\/\//i.test(headers.location || '')) {
      this.emit('location', headers.location, 'ssdp');
    }
  }

  #socket(address) {
    const existing = this.sockets.get(address);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const s = dgram.createSocket('udp4');
      s.on('message', (m) => this.#onMessage(m));
      s.on('error', (e) => {
        // Windows 會把 ICMP 無法送達回報成 ECONNRESET，不影響後續搜尋。
        if (e.code === 'ECONNRESET') return;
        this.sockets.delete(address);
        try { s.close(); } catch {}
        resolve(null);
      });
      s.bind(0, address, () => {
        if (address !== '0.0.0.0') try { s.setMulticastInterface(address); s.setMulticastTTL(4); } catch {}
        this.sockets.set(address, s);
        resolve(s);
      });
    });
  }

  /** 在每張網卡上做 SSDP 多播搜尋（同網段）。 */
  async search() {
    for (const { address } of this.#interfaces()) {
      const s = await this.#socket(address);
      if (!s) continue;
      for (let round = 0; round < 2; round++) {
        for (const st of TARGETS) s.send(searchMessage(SSDP_ADDR, st, 2), SSDP_PORT, SSDP_ADDR, () => {});
      }
    }
  }

  /**
   * 逐一探測指定主機（跨網段）。找到就發出 'location' 事件。
   * @returns 找到的描述檔數量與無法辨識的主機
   */
  async scan(hosts, { linnPort = LINN_PORT, lpecPort = LPEC_PORT, serverProbes = SERVER_PROBES, timeout = 900, concurrency = 160, signal, onProgress = () => {} } = {}) {
    const result = { hosts: hosts.length, found: [], unidentified: [] };
    const hit = (url) => { result.found.push(url); this.emit('location', url, 'scan'); };
    const tasks = [];
    // LINN 埠排在最前面，讓播放器先出現。
    for (const host of hosts) {
      tasks.push(async () => {
        if (!(await tcpOpen(host, linnPort, timeout)) && !(await tcpOpen(host, linnPort, timeout * 2))) return;
        const urls = await locateLinn(host, { port: linnPort, lpecPort });
        if (urls.length) urls.forEach(hit); else result.unidentified.push(host);
      });
    }
    for (const { port, path } of serverProbes) {
      for (const host of hosts) {
        tasks.push(async () => {
          if (!(await tcpOpen(host, port, timeout))) return;
          const url = `http://${host}:${port}${path}`;
          try {
            const res = await request(url, { timeout: 3000, maxBytes: 1024 * 1024 });
            if (res.status === 200 && res.body.includes('ContentDirectory')) hit(url);
          } catch {}
        });
      }
    }
    const udp = await this.#socket('0.0.0.0');
    if (udp) {
      // 少數裝置會回應單播 M-SEARCH，順便試。
      for (const host of hosts) {
        for (const st of ['urn:av-openhome-org:service:Product:1', 'urn:schemas-upnp-org:device:MediaServer:1']) {
          udp.send(searchMessage(host, st, 1), SSDP_PORT, host, () => {});
        }
      }
    }
    let next = 0;
    let done = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
      while (next < tasks.length && !signal?.aborted) {
        await tasks[next++]();
        done++;
        if (done % 16 === 0 || done === tasks.length) onProgress({ done, total: tasks.length, found: result.found.length });
      }
    }));
    result.cancelled = Boolean(signal?.aborted);
    return result;
  }

  /** 手動加入：IP、IP:埠，或完整的描述檔網址。 */
  async resolveManual(text, { linnPort = LINN_PORT, lpecPort = LPEC_PORT } = {}) {
    const input = String(text).trim();
    if (/^http:\/\//i.test(input)) return [new URL(input).href];
    const m = /^([a-z0-9][a-z0-9.-]*)(?::(\d{1,5}))?$/i.exec(input);
    if (!m) throw fail('請輸入 IP 位址、IP:埠，或 http:// 開頭的裝置描述檔網址');
    const port = Number(m[2]) || linnPort;
    if (await tcpOpen(m[1], port, 3000)) {
      const urls = await locateLinn(m[1], { port, lpecPort });
      if (urls.length) return urls;
    }
    const servers = await Promise.all(SERVER_PROBES.map(async (p) => {
      const url = `http://${m[1]}:${p.port}${p.path}`;
      if (!(await tcpOpen(m[1], p.port, 1500))) return null;
      try { return (await request(url, { timeout: 3000 })).status === 200 ? url : null; } catch { return null; }
    }));
    const found = servers.filter(Boolean);
    if (!found.length) throw fail('在 {0} 找不到 LINN 播放器或音樂伺服器', input);
    return found;
  }
}

module.exports = { Discovery, locateLinn, readLpecDevices, parseSsdp, LINN_PORT, LPEC_PORT, SERVER_PROBES };
