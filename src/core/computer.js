'use strict';
// 「這台電腦」：把操作的電腦當成一台播放器，用電腦的喇叭播放音樂庫的曲目。
// 對介面來說它就像一台只有播放佇列的 LINN（同樣的 snapshot、lists 與指令）。
// 佇列與播放順序在這裡；聲音由介面頁面播放（renderer/computer.js），兩邊用 engine 事件與 report() 溝通。
const { EventEmitter } = require('node:events');
const { trackInfo } = require('./didl');
const { request } = require('./http');
const xml = require('./xml');
const { t, fail } = require('./i18n');

const COMPUTER_UDN = 'this-computer';
const MAX_TRACKS = 1000; // 和 LINN 相同
const MAX_FAILURES = 5; // 連續這麼多首都不能播就停下來，不要一路跳到底

const CODECS = { flac: 'FLAC', 'x-flac': 'FLAC', mpeg: 'MP3', mp3: 'MP3', wav: 'WAV', 'x-wav': 'WAV', wave: 'WAV', ogg: 'Ogg', opus: 'Opus', aac: 'AAC', mp4: 'MP4', 'x-m4a': 'MP4' };
const LOSSLESS = ['FLAC', 'WAV'];
const isHttp = (uri) => /^https?:\/\//i.test(uri || '');

/** 同一首曲目在音樂伺服器上的所有位址與格式；有些伺服器除了原檔，也提供轉成常見格式的版本。 */
function resources({ uri, metadata }) {
  const nodes = metadata ? xml.findAll(xml.parse(metadata), 'res') : [];
  const list = nodes.map((n) => {
    const codec = CODECS[/^[^:]*:[^:]*:audio\/([^:;]+)/i.exec(n.attrs.protocolInfo || '')?.[1]?.toLowerCase()] || '';
    return {
      uri: n.text.trim(),
      format: {
        codec, lossless: LOSSLESS.includes(codec), sampleRate: Number(n.attrs.sampleFrequency) || 0, bitDepth: Number(n.attrs.bitsPerSample) || 0,
        bitRate: (Number(n.attrs.bitrate) || 0) * 8, // UPnP 的 bitrate 是每秒位元組數
      },
    };
  }).filter((r) => isHttp(r.uri));
  const first = list.find((r) => r.uri === uri) || { uri, format: { codec: '', lossless: false, sampleRate: 0, bitDepth: 0, bitRate: 0 } };
  return [first, ...list.filter((r) => r.uri !== uri)];
}

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 事件：change 狀態改變；engine 給播放端的指令；problem 要告訴使用者的說明；volume 音量改變（供儲存）。
 */
class ComputerDevice extends EventEmitter {
  constructor({ volume = 50 } = {}) {
    super();
    Object.assign(this, { udn: COMPUTER_UDN, location: '', online: true, focused: false, desc: { udn: COMPUTER_UDN } });
    Object.assign(this, { items: [], order: [], currentId: 0, state: 'Stopped', seconds: 0, duration: 0, at: 0, repeat: false, shuffle: false, volume, mute: false });
    Object.assign(this, { rev: 0, nextId: 1, seq: 0, choices: [], failures: 0 });
  }

  // ---- 狀態 ---------------------------------------------------------------

  has(name) { return ['Transport', 'Volume', 'Playlist'].includes(name); }
  prop() { return undefined; }
  get sources() { return [{ index: 0, name: t('播放佇列'), type: 'Playlist', visible: true }]; }
  get live() { return this.state === 'Playing' || this.state === 'Buffering'; }
  get volumeInfo() { return { value: this.volume, mute: this.mute, max: 100, limit: 100, unity: 0, step: 0 }; }
  get #current() { return this.items.find((x) => x.id === this.currentId); }

  snapshot() {
    const now = this.#current;
    const any = this.items.length > 0;
    return {
      udn: this.udn, local: true, location: '', host: '', online: true, error: '', updateMode: 'events', firmware: { version: '', latest: false },
      room: t('這台電腦'), name: t('電腦喇叭'), modelName: t('電腦喇叭'), manufacturer: '', series: '', image: '',
      features: { transport: true, volume: true, playlist: true, radio: false, pins: false, receiver: false, sender: false },
      standby: false, sources: this.sources, sourceIndex: 0,
      transport: {
        state: this.state, live: this.live, controllable: true, canNext: any, canPrevious: any, canRepeat: true, canShuffle: true,
        canSeek: this.duration > 0 && this.state !== 'Stopped', canPause: true, repeat: this.repeat, shuffle: this.shuffle,
      },
      volume: this.volumeInfo,
      track: now ? { title: now.title, artist: now.artist, album: now.album, art: now.art, duration: now.duration, uri: now.uri, streamTitle: '' }
        : { title: '', artist: '', album: '', art: '', duration: 0, uri: '', streamTitle: '' },
      format: now && this.choices[0] ? { ...this.choices[0].format } : { codec: '', lossless: false, sampleRate: 0, bitDepth: 0, bitRate: 0 },
      time: { duration: this.duration, seconds: Math.floor(this.seconds), at: this.at },
      playlist: { currentId: this.currentId, count: this.items.length, max: MAX_TRACKS },
      radio: { currentId: 0 },
      songcast: { senderUri: '', listeningTo: '' },
      rev: { playlist: this.rev, radio: 0, pins: 0 },
    };
  }

  lists() {
    return {
      rev: { playlist: this.rev, radio: 0, pins: 0 },
      playlist: this.items.map(({ id, title, artist, album, art, duration, uri }) => ({ id, title, artist, album, art, duration, uri })),
      radio: [], pins: [],
    };
  }

  #edited() {
    this.rev++;
    this.emit('change');
  }

  // ---- 播放端 -------------------------------------------------------------

  #tell(cmd, data = {}) { this.emit('engine', { cmd, seq: this.seq, ...data }); }

  #load(seconds = 0) {
    const now = this.#current;
    Object.assign(this, { seq: this.seq + 1, seconds, at: 0, duration: now.duration });
    this.#tell('load', {
      uri: this.choices[0].uri, seconds, play: this.live, title: now.title, artist: now.artist, album: now.album, art: now.art,
    });
  }

  #start(id) {
    this.currentId = id;
    this.choices = resources(this.#current);
    this.state = 'Buffering';
    this.#load();
    this.emit('change');
  }

  #halt() {
    Object.assign(this, { state: 'Stopped', seconds: 0, at: 0, seq: this.seq + 1 });
    this.#tell('stop');
  }

  /** 播放端的回報；seq 不同表示是上一首的，不理會。 */
  report(m = {}) {
    if (m.type === 'ready') { // 介面剛載入（例如切換語言），從原本的位置接續
      this.#tell('volume', { volume: this.volume, mute: this.mute });
      const since = this.state === 'Playing' && this.at ? (Date.now() - this.at) / 1000 : 0;
      if (this.#current && this.state !== 'Stopped') this.#load(this.seconds + since);
      return;
    }
    if (m.seq !== this.seq || !this.#current || this.state === 'Stopped') return;
    if (m.type === 'ended') { this.failures = 0; this.#advance(); return; }
    if (m.type === 'error') { this.#failed(m.seq); return; }
    if (m.type === 'next' || m.type === 'previous') { this[m.type](); return; } // Windows 的媒體控制面板
    if (Number.isFinite(m.seconds)) Object.assign(this, { seconds: m.seconds, at: Date.now() });
    if (m.duration > 0 && Number.isFinite(m.duration)) this.duration = Math.round(m.duration);
    if (m.type === 'playing') Object.assign(this, { state: 'Playing', failures: 0 });
    else if (m.type === 'paused') this.state = 'Paused';
    else if (m.type === 'waiting' && this.state === 'Playing') this.state = 'Buffering';
    this.emit('change');
  }

  /** 介面關閉了，不會再有聲音；保留佇列與位置。 */
  detach() {
    if (!this.live) return;
    this.state = 'Paused';
    this.emit('change');
  }

  async #failed(seq) {
    if (this.choices.length > 1) { // 換伺服器提供的另一種格式
      this.choices = this.choices.slice(1);
      this.#load(this.seconds);
      this.emit('change');
      return;
    }
    const { title, uri } = this.#current;
    const status = /^https:/i.test(uri) ? -1 : await request(uri, { method: 'HEAD', timeout: 4000 }).then((r) => r.status, () => 0); // 只查得了 http
    if (seq !== this.seq) return; // 查詢期間使用者已經改播別首
    this.emit('problem', status === 0 ? t('連不到音樂伺服器，無法播放「{0}」。', title)
      : status === 404 || status === 410 ? t('音樂伺服器上找不到「{0}」。', title)
        : t('這台電腦無法播放「{0}」的音樂格式，可以改選 LINN 播放。', title));
    this.failures++;
    if (!this.live || status === 0 || this.failures >= Math.min(MAX_FAILURES, this.items.length)) {
      this.failures = 0;
      this.#halt();
      this.emit('change');
    } else this.#advance();
  }

  // ---- 播放順序 -----------------------------------------------------------

  get #sequence() { return this.shuffle ? this.order : this.items.map((x) => x.id); }

  #neighbour(step) {
    const ids = this.#sequence;
    const at = ids.indexOf(this.currentId) + step;
    return ids[at] ?? (this.repeat ? ids.at(step > 0 ? 0 : -1) : undefined);
  }

  /** 一首播完後接下一首；整個佇列播完就停在第一首。 */
  #advance() {
    const id = this.#neighbour(1);
    if (id !== undefined) { this.#start(id); return; }
    this.currentId = this.#sequence[0] ?? 0;
    this.choices = this.#current ? resources(this.#current) : [];
    this.duration = this.#current?.duration || 0;
    this.#halt();
    this.emit('change');
  }

  // ---- 指令（和 LinnDevice 同名）------------------------------------------

  play() {
    if (!this.items.length) throw fail('佇列是空的，請先從音樂庫選擇曲目');
    if (this.live) return;
    if (this.state === 'Paused') {
      this.state = 'Buffering';
      this.#tell('play');
      this.emit('change');
    } else this.#start(this.#current ? this.currentId : this.#sequence[0]);
  }

  pause() {
    if (!this.live) return;
    this.state = 'Paused';
    this.#tell('pause');
    this.emit('change');
  }

  stop() { this.#halt(); this.emit('change'); }
  togglePlay() { if (this.live) this.pause(); else this.play(); }
  next() { const id = this.#neighbour(1); if (id !== undefined) this.#start(id); }
  previous() { const id = this.#neighbour(-1) ?? this.#sequence[0]; if (id !== undefined) this.#start(id); }

  seek(seconds) {
    const n = Math.max(0, Math.floor(Number(seconds) || 0));
    if (this.state === 'Stopped' || !this.duration) return;
    Object.assign(this, { seconds: Math.min(n, this.duration), at: Date.now() });
    this.#tell('seek', { seconds: this.seconds });
    this.emit('change');
  }

  setRepeat(on) { this.repeat = Boolean(on); this.emit('change'); }

  setShuffle(on) {
    this.shuffle = Boolean(on);
    if (this.shuffle) { // 目前的曲目放最前面，其他的都會輪到
      const rest = shuffled(this.items.map((x) => x.id).filter((id) => id !== this.currentId));
      this.order = this.#current ? [this.currentId, ...rest] : rest;
    }
    this.emit('change');
  }

  setSource() {} // 只有播放佇列

  playTrack(id) {
    if (!this.items.some((x) => x.id === Number(id))) throw fail('播放佇列剛剛變更過，請再試一次');
    this.failures = 0;
    this.#start(Number(id));
  }

  removeTrack(id) {
    const gone = Number(id);
    const next = gone === this.currentId ? this.#neighbour(1) : undefined;
    this.items = this.items.filter((x) => x.id !== gone);
    this.order = this.order.filter((x) => x !== gone);
    if (gone === this.currentId) {
      const { live } = this;
      this.#halt();
      this.currentId = next === undefined || next === gone ? this.#sequence[0] ?? 0 : next;
      this.choices = this.#current ? resources(this.#current) : [];
      this.duration = this.#current?.duration || 0;
      if (live && next !== undefined && next !== gone) this.#start(next);
    }
    this.#edited();
  }

  clearPlaylist() {
    this.#halt();
    Object.assign(this, { items: [], order: [], currentId: 0, duration: 0, choices: [] });
    this.#edited();
  }

  /** 移到 afterId 之後（0 = 最前面）；代號不會改變。 */
  moveTrack(id, afterId) {
    const item = this.items.find((x) => x.id === Number(id));
    const rest = this.items.filter((x) => x !== item);
    const at = Number(afterId) ? rest.findIndex((x) => x.id === Number(afterId)) : -1;
    if (!item || (Number(afterId) && at < 0)) throw fail('播放佇列剛剛變更過，請再試一次');
    rest.splice(at + 1, 0, item);
    this.items = rest;
    this.#edited();
    return {};
  }

  /** mode：end 加到最後、next 接著播、now 插入並立即播放、replace 取代整個佇列並播放。 */
  addTracks(tracks, mode = 'end') {
    const list = tracks.filter((x) => isHttp(x.uri));
    if (!list.length) throw fail('沒有可播放的曲目');
    const room = MAX_TRACKS - (mode === 'replace' ? 0 : this.items.length);
    if (room <= 0) throw fail('播放佇列已滿');
    if (mode === 'replace') this.clearPlaylist();
    const added = list.slice(0, room).map(({ uri, metadata = '' }) => {
      const info = trackInfo(metadata, uri);
      return { ...info, id: this.nextId++, uri, metadata, title: info.title || decodeURIComponent(new URL(uri).pathname.split('/').pop().replace(/%(?![0-9a-f]{2})/gi, '%25')) };
    });
    const ids = added.map((x) => x.id);
    const afterCurrent = (mode === 'next' || mode === 'now') && this.#current;
    const insert = (into, at, values) => [...into.slice(0, at), ...values, ...into.slice(at)];
    this.items = insert(this.items, afterCurrent ? this.items.indexOf(this.#current) + 1 : this.items.length, added);
    if (this.shuffle) this.order = afterCurrent ? insert(this.order, this.order.indexOf(this.currentId) + 1, ids) : [...this.order, ...shuffled(ids)];
    if (mode === 'now' || mode === 'replace') { this.failures = 0; this.#start(ids[0]); }
    this.#edited();
    return { added: added.length, total: list.length };
  }

  queueTracks() { return this.items.map(({ uri, metadata }) => ({ uri, metadata })); }

  /** 在 LINN 存下的佇列可能有 TIDAL、Qobuz 等曲目，電腦沒有權限播放，略過。 */
  restoreQueue(tracks, mode) {
    const r = this.addTracks(tracks, mode);
    const skipped = tracks.length - r.total;
    if (skipped) this.emit('problem', t('有 {0} 首不是來自音樂伺服器（例如 TIDAL、Qobuz），這台電腦無法播放，已略過。', skipped));
    return r;
  }

  setVolume(value, cap = Infinity) {
    const v = Math.round(Number(value));
    if (!Number.isFinite(v)) throw fail('音量數值不正確');
    this.volume = Math.max(0, Math.min(v, 100, cap));
    this.#tell('volume', { volume: this.volume, mute: this.mute });
    this.emit('volume', this.volume);
    this.emit('change');
  }

  stepVolume(delta, cap = Infinity) {
    if (delta > 0 && this.volume >= Math.min(100, cap)) return;
    this.setVolume(this.volume + Math.sign(delta), cap);
  }

  setMute(on) {
    this.mute = Boolean(on);
    this.#tell('volume', { volume: this.volume, mute: this.mute });
    this.emit('change');
  }

  async relocate() {} // 沒有網路位址
  async close() {}
}
// 介面不會顯示這些按鈕，只是避免直接呼叫時出現看不懂的錯誤。
for (const name of ['setStandby', 'playRadio', 'invokePin', 'joinSongcast', 'leaveSongcast']) {
  ComputerDevice.prototype[name] = () => { throw fail('「這台電腦」沒有這個功能'); };
}

module.exports = { ComputerDevice, COMPUTER_UDN, resources };
