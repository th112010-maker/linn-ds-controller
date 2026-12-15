'use strict';
// 把電腦的聲音即時送到播放器：在本機開一個 WAV 串流，讓播放器當成電台來播。
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { fail, t } = require('./i18n');
const xml = require('./xml');
const { SongcastCaster } = require('./songcast');

const RATE = 48000;
const BITS = 24;
const FRAME = (BITS / 8) * 2; // 雙聲道
const MAX_LAG = RATE * FRAME * 2; // 播放器來不及收時最多積 2 秒，再多就丟掉，免得越來越慢

/** 檔案長度填 0：LINN 會當成沒有結尾的串流。 */
function wavHeader() {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * FRAME, 28);
  h.writeUInt16LE(FRAME, 32);
  h.writeUInt16LE(BITS, 34);
  h.write('data', 36);
  return h;
}

const metadata = (title, uri) => '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
  + `<item id="0" parentID="0" restricted="1"><dc:title>${xml.escape(title)}</dc:title><upnp:class>object.item.audioItem.audioBroadcast</upnp:class>`
  + `<res protocolInfo="http-get:*:audio/wav:*">${xml.escape(uri)}</res></item></DIDL-Lite>`;

/** 事件：change（狀態改變）。同時只送到一台播放器。 */
class Caster extends EventEmitter {
  constructor({ connectMs = 15000, lostMs = 8000, log = () => {} } = {}) {
    super();
    Object.assign(this, { connectMs, lostMs, log });
    this.clients = new Set();
    this.before = new Map(); // 各播放器原本的電台，還原之前都留著
    this.session = null;
  }

  /** 給介面的狀態；null 表示沒有在傳送。 */
  get state() { return this.session && { udn: this.session.device.udn, connected: this.session.connected }; }

  /**
   * 開始傳送。播放器連上才算成功；連不上多半是防火牆擋住，會先還原播放器再回報。
   * @param prepare 播放器準備好之前要做的事（例如從待機喚醒後調回音量）
   */
  async start(device, { port = 0, prepare = async () => {} } = {}) {
    if (this.session) await this.stop();
    const session = { device, path: `/${crypto.randomUUID()}/pc.wav`, connected: false };
    this.session = session;
    this.emit('change');
    try {
      await this.#listen(port);
      await prepare();
      session.restore = await device.radioState();
      // 上次在別處改播時沒有還原，電台頻道還是我們的舊網址，要用更早記下的。
      if (session.restore.uri.endsWith('/pc.wav')) session.restore = { ...session.restore, id: 0, uri: '', metadata: '', ...this.before.get(device.udn) };
      const { id: radioId, uri: radioUri, metadata: radioMetadata } = session.restore;
      this.before.set(device.udn, { id: radioId, uri: radioUri, metadata: radioMetadata });
      const uri = `http://${device.desc.localAddress}:${this.server.address().port}${session.path}`;
      const joined = new Promise((resolve, reject) => {
        session.joined = resolve;
        session.abort = () => reject(fail('已停止傳送'));
        session.timer = setTimeout(() => reject(Object.assign(fail('「{0}」連不到這台電腦，多半是 Windows 防火牆擋住了連線。', device.snapshot().room), { code: 'CAST_BLOCKED' })), this.connectMs);
      });
      joined.catch(() => {}); // 下指令失敗時沒有人在等它
      await device.playStream(uri, metadata(t('電腦的聲音'), uri));
      await joined;
    } catch (e) {
      if (this.session === session) await this.stop();
      throw e;
    } finally {
      clearTimeout(session.timer);
    }
    if (this.session !== session) throw fail('已停止傳送');
    session.connected = true;
    this.emit('change');
  }

  /** 停止傳送，並讓播放器回到原本的音源。播放器已經改放別的東西時不去動它。 */
  async stop() {
    const { session } = this;
    if (!session) return;
    this.session = null;
    clearTimeout(session.timer);
    clearTimeout(session.lost);
    session.abort?.();
    this.emit('change');
    if (session.restore) await session.device.endStream(session.path, session.restore).catch((e) => this.log(e.message));
    for (const res of this.clients) res.destroy();
    if (!this.session) this.#close();
  }

  /** 送出一段 24 位元、48 kHz、雙聲道的聲音。 */
  push(chunk) {
    for (const res of this.clients) if (res.writableLength < MAX_LAG) res.write(chunk);
  }

  async #listen(port) {
    if (this.server) return;
    const open = (p) => new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.#serve(req, res));
      server.once('error', reject);
      server.listen(p, () => { server.off('error', reject); resolve(server); });
    });
    this.server = await open(port).catch((e) => {
      this.log(`串流埠 ${port} 無法使用（${e.message}），改用自動配置`);
      return open(0);
    });
    this.server.on('error', (e) => this.log(e.message));
  }

  #close() {
    this.server?.closeAllConnections();
    this.server?.close();
    this.server = null;
  }

  /** 網址含隨機字串，而且只給正在使用的那台播放器，同網路的其他裝置聽不到。 */
  #serve(req, res) {
    const { session } = this;
    const from = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (!session || req.url !== session.path || from !== session.device.desc.host) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', Connection: 'close' });
    if (req.method === 'HEAD') { res.end(); return; }
    res.write(wavHeader());
    req.socket.setNoDelay(true);
    this.clients.add(res);
    clearTimeout(session.lost);
    session.joined?.();
    res.on('error', () => {});
    res.on('close', () => {
      this.clients.delete(res);
      // 播放器可能馬上重連；等一下還是沒有，就是有人按了停止或換了音源。
      if (this.session !== session || !session.connected || this.clients.size) return;
      clearTimeout(session.lost);
      session.lost = setTimeout(() => { if (this.session === session && !this.clients.size) this.stop(); }, this.lostMs);
    });
  }
}

/** 依播放器與設定選擇 Songcast 或電台串流；對外的介面和 Caster 相同。 */
class Cast extends EventEmitter {
  constructor(options = {}) {
    super();
    this.radio = new Caster(options);
    this.songcast = new SongcastCaster(options);
    for (const c of [this.radio, this.songcast]) c.on('change', () => this.emit('change'));
  }

  get active() { return this.songcast.session ? this.songcast : this.radio.session ? this.radio : null; }
  get state() { const s = this.active?.state; return s ? { mode: 'radio', ...s } : null; }
  get server() { return this.radio.server; }
  get socket() { return this.songcast.socket; }

  /** mode：songcast 或 radio。 */
  async start(device, { mode = 'radio', ...options } = {}) {
    const [use, other] = mode === 'songcast' ? [this.songcast, this.radio] : [this.radio, this.songcast];
    if (other.session) await other.stop();
    return use.start(device, options);
  }

  push(chunk) { this.active?.push(chunk); }
  async stop() { await Promise.all([this.radio.stop(), this.songcast.stop()]); }
}

module.exports = { Caster, Cast };
