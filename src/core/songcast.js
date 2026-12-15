'use strict';
// 用 Songcast（OpenHome 的 OHU 單點傳送）把電腦的聲音送到 LINN。
// 播放器只先緩衝設定的延遲（預設 200 毫秒），比當成電台播放的 3–5 秒短得多，影片和聲音才對得上。
// 協定參考 OpenHome 公開的 ohSongcast／ohPipeline 原始碼：播放器送 Join／Listen 到這台電腦，這台電腦把聲音送回它的來源位址。
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { fail, t } = require('./i18n');
const xml = require('./xml');

const RATE = 48000;
const BITS = 24;
const CHANNELS = 2;
const FRAME = (BITS / 8) * CHANNELS;
const SAMPLES = 192; // 每個封包 4 毫秒；1213 位元組，不會超過一般網路的 MTU 而被切開
const PACKET = SAMPLES * FRAME;
const HISTORY = 250; // 留 1 秒的封包，播放器漏收時可以補送
const CODEC = Buffer.from('PCM');
const EXPIRE_MS = 10000; // 播放器每 2.5–5 秒會送一次 Listen；超過這個時間沒消息就當它離開了

const TYPE = { join: 0, listen: 1, leave: 2, audio: 3, track: 4, metatext: 5, slave: 6, resend: 7 };
const FLAG = { halt: 1, lossless: 2, resent: 8 };

function header(type, body) {
  const h = Buffer.alloc(8);
  h.write('Ohm ', 0, 'latin1');
  h.writeUInt8(1, 4);
  h.writeUInt8(type, 5);
  h.writeUInt16BE(8 + body.length, 6);
  return Buffer.concat([h, body]);
}

/** 延遲的單位是 1/(取樣率 × 256) 秒（48 kHz 系列）。 */
const latencyUnits = (ms) => Math.round(ms * RATE * 256 / 1000);

function audioMessage({ frame, sampleStart, latencyMs, samples, flags, data }) {
  const a = Buffer.alloc(50);
  a.writeUInt8(50, 0);
  a.writeUInt8(FLAG.lossless | flags, 1);
  a.writeUInt16BE(samples, 2);
  a.writeUInt32BE(frame >>> 0, 4);
  a.writeUInt32BE(0, 8); // 網路時間戳（不使用，和官方的電腦版傳送程式一樣）
  a.writeUInt32BE(latencyUnits(latencyMs), 12);
  a.writeUInt32BE(0, 16); // 媒體時間戳
  a.writeBigUInt64BE(BigInt(sampleStart), 20);
  a.writeBigUInt64BE(0n, 28); // 總長度未知：連續串流
  a.writeUInt32BE(RATE, 36);
  a.writeUInt32BE(RATE * BITS * CHANNELS, 40);
  a.writeInt16BE(0, 44);
  a.writeUInt8(BITS, 46);
  a.writeUInt8(CHANNELS, 47);
  a.writeUInt8(0, 48);
  a.writeUInt8(CODEC.length, 49);
  return header(TYPE.audio, Buffer.concat([a, CODEC, data]));
}

function textMessage(type, fields) {
  const parts = fields.map((f) => Buffer.from(f, 'utf8'));
  const h = Buffer.alloc(4 + 4 * parts.length);
  h.writeUInt32BE(1, 0); // 序號
  parts.forEach((p, i) => h.writeUInt32BE(p.length, 4 + 4 * i));
  return header(type, Buffer.concat([h, ...parts]));
}

const metadata = (title, uri) => '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
  + `<item id="0" parentID="0" restricted="1"><dc:title>${xml.escape(title)}</dc:title><upnp:class>object.item.audioItem</upnp:class>`
  + `<res protocolInfo="ohu:*:*:u">${xml.escape(uri)}</res></item></DIDL-Lite>`;

/** 解析收到的封包；不是 Songcast 的回傳 null。 */
function parse(msg) {
  if (msg.length < 8 || msg.toString('latin1', 0, 4) !== 'Ohm ' || msg.readUInt8(4) !== 1) return null;
  const type = msg.readUInt8(5);
  if (type !== TYPE.resend) return { type };
  const count = msg.length >= 12 ? msg.readUInt32BE(8) : 0;
  const frames = [];
  for (let i = 0; i < count && 12 + 4 * i + 4 <= msg.length; i++) frames.push(msg.readUInt32BE(12 + 4 * i));
  return { type, frames };
}

/** 介面和 Caster 相同。事件：change（狀態改變）。同時只送到一台播放器。 */
class SongcastCaster extends EventEmitter {
  constructor({ connectMs = 15000, lostMs = 8000, latencyMs = 200, log = () => {} } = {}) {
    super();
    Object.assign(this, { connectMs, lostMs, latencyMs, log });
    this.before = new Map(); // 各播放器原本的音源與 Songcast 來源，還原之前都留著
    this.session = null;
    this.socket = null;
  }

  get state() { return this.session && { udn: this.session.device.udn, connected: this.session.connected, mode: 'songcast' }; }

  /** 開始傳送。播放器送來 Join 才算成功；收不到多半是防火牆擋住，會先還原播放器再回報。 */
  async start(device, { port = 0, prepare = async () => {}, latencyMs = this.latencyMs } = {}) {
    if (this.session) await this.stop();
    const session = { device, connected: false, target: null, frame: 0, sampleStart: 0, pending: Buffer.alloc(0), history: new Map(), latencyMs };
    this.session = session;
    this.emit('change');
    try {
      await this.#listen(port);
      await prepare();
      session.uri = `ohu://${device.desc.localAddress}:${this.socket.address().port}`;
      session.restore = await device.receiverState();
      // 上次沒有還原（例如程式被強制關閉），播放器記得的還是這台電腦，要用更早記下的。
      if (session.restore.uri === session.uri) session.restore = { ...session.restore, uri: '', metadata: '', ...this.before.get(device.udn) };
      const { source, uri, metadata: before } = session.restore;
      this.before.set(device.udn, { source, uri, metadata: before });
      const joined = new Promise((resolve, reject) => {
        session.joined = resolve;
        session.abort = () => reject(fail('已停止傳送'));
        session.timer = setTimeout(() => reject(Object.assign(fail('「{0}」連不到這台電腦，多半是 Windows 防火牆擋住了連線。', device.snapshot().room), { code: 'CAST_BLOCKED' })), this.connectMs);
      });
      joined.catch(() => {});
      session.track = metadata(t('電腦的聲音'), session.uri);
      await device.playSongcast(session.uri, session.track);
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
    clearInterval(session.expiry);
    session.abort?.();
    this.emit('change');
    if (session.restore) await session.device.endSongcast(session.uri, session.restore).catch((e) => this.log(e.message));
    if (!this.session) this.#close();
  }

  /** 送出一段 24 位元、48 kHz、雙聲道的聲音（little-endian，和擷取端相同）。 */
  push(chunk) {
    const s = this.session;
    if (!s) return;
    let data = s.pending.length ? Buffer.concat([s.pending, chunk]) : chunk;
    let at = 0;
    for (; at + PACKET <= data.length; at += PACKET) this.#audio(s, data.subarray(at, at + PACKET));
    s.pending = Buffer.from(data.subarray(at));
  }

  #audio(s, little) {
    if (!s.target) { s.sampleStart += SAMPLES; return; }
    const big = Buffer.allocUnsafe(PACKET);
    for (let i = 0; i < PACKET; i += 3) { big[i] = little[i + 2]; big[i + 1] = little[i + 1]; big[i + 2] = little[i]; }
    const info = { frame: s.frame, sampleStart: s.sampleStart, latencyMs: s.latencyMs, samples: SAMPLES, data: big };
    this.#send(audioMessage({ ...info, flags: 0 }), s.target);
    s.history.set(s.frame, info);
    s.history.delete(s.frame - HISTORY);
    s.frame = (s.frame + 1) >>> 0;
    s.sampleStart += SAMPLES;
  }

  async #listen(port) {
    if (this.socket) return;
    const open = (p) => new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      socket.once('error', reject);
      socket.bind(p, () => { socket.off('error', reject); resolve(socket); });
    });
    this.socket = await open(port).catch((e) => {
      this.log(`Songcast 埠 ${port} 無法使用（${e.message}），改用自動配置`);
      return open(0);
    });
    this.socket.on('error', (e) => this.log(e.message));
    this.socket.on('message', (msg, from) => this.#receive(msg, from));
  }

  #close() {
    this.socket?.close();
    this.socket = null;
  }

  #send(msg, to) {
    try { this.socket?.send(msg, to.port, to.address); } catch (e) { this.log(e.message); }
  }

  /** 只理會選取的那台播放器，同網路的其他裝置收不到聲音。 */
  #receive(msg, from) {
    const s = this.session;
    const m = parse(msg);
    if (!s || !m || from.address !== s.device.desc.host) return;
    const same = s.target && s.target.address === from.address && s.target.port === from.port;
    if (m.type === TYPE.join || m.type === TYPE.listen) {
      if (!same) {
        s.target = { address: from.address, port: from.port };
        this.log(`Songcast：${from.address}:${from.port} 開始接收`);
      }
      s.seen = Date.now();
      clearTimeout(s.lost);
      s.expiry ??= setInterval(() => { if (this.session === s && s.target && Date.now() - s.seen > EXPIRE_MS) this.#gone(s); }, 1000);
      if (m.type === TYPE.join || !same) {
        this.#send(textMessage(TYPE.track, [s.uri, s.track]), s.target);
        this.#send(textMessage(TYPE.metatext, ['']), s.target);
      }
      s.joined?.();
    } else if (m.type === TYPE.leave && same) {
      this.#send(header(TYPE.leave, Buffer.alloc(0)), s.target);
      s.target = null;
      this.#gone(s);
    } else if (m.type === TYPE.resend && same) {
      for (const f of m.frames) {
        const info = s.history.get(f);
        if (info) this.#send(audioMessage({ ...info, flags: FLAG.resent }), s.target);
      }
    }
  }

  /** 播放器離開了：可能馬上又加入（例如重新選了來源）；等一下還是沒有，就是有人換了音源或待機。 */
  #gone(s) {
    if (!s.connected) return;
    s.target = null;
    clearTimeout(s.lost);
    s.lost = setTimeout(() => { if (this.session === s && !s.target) this.stop(); }, this.lostMs);
  }
}

module.exports = { SongcastCaster, audioMessage, parse, latencyUnits, PACKET, SAMPLES };
