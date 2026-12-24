'use strict';
const { EventEmitter } = require('node:events');
const { soap, fetchDescription, OH } = require('./upnp');
const { trackInfo } = require('./didl');
const xml = require('./xml');
const { fail, t } = require('./i18n');

const bool = (v) => /^(1|true|yes)$/i.test(String(v ?? '').trim());
const int = (v, fallback = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : fallback; };
const same = (...names) => Object.fromEntries(names.map((n) => [n, n]));

// 讀取狀態用的動作：[頻率， 動作， { 輸出引數： 事件變數名稱 }]。
// 事件與輪詢最後都寫進同一份 props，因此上層不需要知道資料是怎麼來的。
//   live  每秒讀取    fast  輪流讀取，數秒一輪    slow  很少變動
const READS = {
  Product: [
    ['slow', 'Product', { Room: 'ProductRoom', Name: 'ProductName', ImageUri: 'ProductImageUri', ImageHiresUri: 'ProductImageHiresUri' }],
    ['slow', 'Model', { Name: 'ModelName' }],
    ['slow', 'SourceXml', { Value: 'SourceXml' }],
    ['fast', 'Standby', { Value: 'Standby' }],
    ['fast', 'SourceIndex', { Value: 'SourceIndex' }],
  ],
  Volume: [
    ['slow', 'Characteristics', same('VolumeMax', 'VolumeUnity', 'VolumeMilliDbPerStep')],
    ['slow', 'VolumeLimit', { Value: 'VolumeLimit' }],
    ['live', 'Volume', { Value: 'Volume' }],
    ['fast', 'Mute', { Value: 'Mute' }],
  ],
  Info: [
    ['live', 'Counters', same('TrackCount', 'DetailsCount', 'MetatextCount')],
  ],
  Time: [['live', 'Time', same('Duration', 'Seconds')]],
  Transport: [
    ['live', 'TransportState', { State: 'TransportState' }],
    ['fast', 'ModeInfo', same('CanSkipNext', 'CanSkipPrevious', 'CanRepeat', 'CanShuffle')],
    ['fast', 'StreamInfo', same('StreamId', 'CanSeek', 'CanPause')],
    ['fast', 'Repeat', same('Repeat')],
    ['fast', 'Shuffle', same('Shuffle')],
  ],
  Playlist: [
    ['slow', 'TracksMax', { Value: 'TracksMax' }],
    ['fast', 'TransportState', { Value: 'TransportState' }],
    ['fast', 'Repeat', { Value: 'Repeat' }],
    ['fast', 'Shuffle', { Value: 'Shuffle' }],
    ['fast', 'Id', { Value: 'Id' }],
    ['fast', 'IdArray', { Array: 'IdArray' }],
  ],
  Radio: [
    ['slow', 'IdArray', { Array: 'IdArray' }],
    ['fast', 'TransportState', { Value: 'TransportState' }],
    ['fast', 'Id', { Value: 'Id' }],
  ],
  Receiver: [
    ['fast', 'TransportState', { Value: 'TransportState' }],
    ['fast', 'Sender', same('Uri', 'Metadata')],
  ],
  Sender: [['slow', 'Metadata', { Value: 'Metadata' }]],
  Pins: [['slow', 'GetIdArray', same('IdArray')]],
};
// Info 的內容只在計數器變動時才讀取。
const INFO_DETAILS = {
  TrackCount: ['Track', same('Uri', 'Metadata')],
  DetailsCount: ['Details', same('Duration', 'BitRate', 'BitDepth', 'SampleRate', 'Lossless', 'CodecName')],
  MetatextCount: ['Metatext', { Value: 'Metatext' }],
};
const POLL_TIMEOUT = 3000;

const SERIES = ['Klimax', 'Akurate', 'Majik', 'Selekt', 'Sneaky', 'Sekrit', 'Kustom', 'Kiko', 'Renew', 'Series 3', '360'];

/** IdArray 是 base64 編碼的 big-endian 32 位元整數陣列。 */
function decodeIdArray(base64) {
  const buf = Buffer.from(String(base64 || '').replace(/\s/g, ''), 'base64');
  const ids = [];
  for (let i = 0; i + 4 <= buf.length; i += 4) ids.push(buf.readUInt32BE(i));
  return ids;
}

const MOVE_AROUND_LIMIT = 50; // 每首要三個指令，太遠會等很久
const STALE_MS = 10000; // 移動曲目後，多久內收到的清單可能還是舊的

class LinnDevice extends EventEmitter {
  /**
   * @param location 裝置描述檔網址
   * @param options.events EventServer;省略則只用輪詢
   */
  constructor(location, { events, log = () => {}, tickMs = 1000, retryMs = 10000, eventGraceMs = 6000 } = {}) {
    super();
    Object.assign(this, { location, events, log, tickMs, retryMs, eventGraceMs });
    this.desc = null;
    this.online = false;
    this.error = '';
    this.closed = false;
    this.props = {};
    this.subs = new Map();
    this.tracks = new Map();
    this.presets = new Map();
    this.pins = [];
    this.rev = { playlist: 0, radio: 0, pins: 0 };
    this.moves = 0;
    this.replaced = new Map(); // 剛被刪除或取代的曲目代號 → 時間
    this.loading = {};
    this.timeAt = 0;
    this.failures = 0;
    this.retries = 0;
    this.ticks = 0;
    this.cursor = 0;
    this.focused = true;
    this.pendingVolume = null;
    this.firmware = { version: '', latest: false };
  }

  get udn() { return this.desc?.udn; }
  svc(name) { return this.desc?.services[`${OH}/${name}`]; }
  has(name) { return Boolean(this.svc(name)); }
  prop(service, name) { return this.props[service]?.[name]; }

  #call(service, action, args, options) {
    const s = this.svc(service);
    if (!s) return Promise.reject(fail('這台裝置不支援 {0} 功能', service));
    return soap(s, action, args, options);
  }

  // ---- 連線 ---------------------------------------------------------------

  async connect(desc) {
    clearTimeout(this.retryTimer);
    clearInterval(this.timer);
    if (this.closed) return;
    try {
      this.desc = desc || await fetchDescription(this.location);
      this.location = this.desc.location;
      await this.#dropSubscriptions();
      await this.#run(this.#reads(['slow', 'live', 'fast']), { strict: true });
      if (this.closed) return;
      this.online = true;
      this.retries = 0;
      this.error = '';
      this.failures = 0;
      this.#subscribeAll();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.#tick(), this.tickMs);
    } catch (e) {
      this.#goOffline(e);
    }
    this.emit('change');
  }

  #goOffline(e) {
    if (this.closed) return;
    this.log(`${this.desc?.friendlyName || this.location} 離線：${e.message}`);
    clearInterval(this.timer);
    this.online = false;
    this.error = e.message;
    this.#dropSubscriptions();
    clearTimeout(this.retryTimer);
    // 第一次失敗多半只是播放器一時忙不過來，很快再試一次；之後才放慢。
    this.retryTimer = setTimeout(() => this.connect(), this.retries++ ? this.retryMs : Math.min(2000, this.retryMs));
    this.emit('change');
  }

  /** 韌體版本來自 LINN 自家的服務，不是每台都有；讀不到就不顯示。連線穩定後才讀，避免和連線時的大量讀取搶資源。 */
  async #readFirmware() {
    const read = (name, action) => {
      const s = this.desc.services[`linn-co-uk/${name}`];
      return s ? soap(s, action, undefined, { timeout: POLL_TIMEOUT }).catch(() => ({})) : {};
    };
    const version = String((await read('Volkano', 'SoftwareVersion')).aSoftwareVersion || '').trim();
    let latest = false;
    try { latest = JSON.parse((await read('Update', 'GetSoftwareStatus')).SoftwareStatus).status === 'on_latest'; } catch {}
    if (this.closed || (this.firmware.version === version && this.firmware.latest === latest)) return;
    this.firmware = { version, latest };
    this.emit('change');
  }

  /** 位址改變(DHCP)或收到 byebye 時，重新連線。 */
  relocate(location) {
    this.location = location;
    return this.connect();
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
    clearTimeout(this.nudgeTimer);
    await this.#dropSubscriptions();
  }

  // ---- 事件訂閱 -----------------------------------------------------------

  #subscribeAll() {
    if (!this.events) return;
    this.eventsRefused = false;
    for (const name of Object.keys(READS)) {
      const service = this.svc(name);
      if (service?.eventSubURL && !this.subs.has(name)) this.#subscribe(name, service);
    }
    this.subscribedAt = Date.now();
    this.lastEventAt = Date.now();
  }

  #subscribe(name, service) {
    const forget = () => { if (this.subs.get(name) === sub) this.subs.delete(name); };
    const sub = this.events.subscribe(service, this.desc.localAddress, (props) => {
      this.lastEventAt = Date.now();
      this.#apply(name, props);
    }, forget);
    this.subs.set(name, sub);
    sub.open().catch((e) => {
      // LINN 基於安全考量，會拒絕(412)來自其他網段的事件訂閱；這時直接改用輪詢，不再重試。
      if (e.status === 412) this.eventsRefused = true;
      else this.log(e.message);
      sub.close();
      forget();
    });
  }

  #dropSubscriptions() {
    const list = [...this.subs.values()];
    this.subs.clear();
    return Promise.all(list.map((s) => s.close()));
  }

  #evented(name) { return Boolean(this.subs.get(name)?.received); }

  get updateMode() {
    const names = Object.keys(READS).filter((n) => this.has(n));
    const n = names.filter((x) => this.#evented(x)).length;
    return n === 0 ? 'polling' : n === names.length ? 'events' : 'mixed';
  }

  // ---- 輪詢 ---------------------------------------------------------------

  async #read(service, action, map) {
    const moves = this.moves;
    const out = await this.#call(service, action, undefined, { timeout: POLL_TIMEOUT });
    const props = {};
    for (const [arg, variable] of Object.entries(map)) if (arg in out) props[variable] = out[arg];
    if (action === 'Counters') await this.#readInfo(props);
    if (service === 'Playlist' && moves !== this.moves) delete props.IdArray; // 讀取期間移動過曲目，順序已經過時
    this.#apply(service, props);
  }

  async #readInfo(counters) {
    const changed = Object.keys(INFO_DETAILS).filter((k) => counters[k] !== this.prop('Info', k));
    for (const k of changed) await this.#read('Info', ...INFO_DETAILS[k]);
    // 換曲時，目前曲目與可用操作通常也跟著改變。
    if (changed.includes('TrackCount') && this.online) this.#nudge();
  }

  /** 要讀取的項目；已由事件提供的服務不必再讀。 */
  #reads(tiers) {
    return Object.keys(READS).filter((n) => this.has(n) && !this.#evented(n))
      .flatMap((n) => READS[n].filter(([tier]) => tiers.includes(tier)).map(([, action, map]) => [n, action, map]));
  }

  /** 連線層錯誤會丟出；裝置回報的 UPnP 錯誤只記錄。最多同時三個要求，避免壓垮嵌入式裝置。 */
  async #run(reads, { strict = false } = {}) {
    let i = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (i < reads.length) {
        const [service, action, map] = reads[i++];
        try {
          await this.#read(service, action, map);
        } catch (e) {
          if (e.name !== 'UpnpError' || (strict && service === 'Product')) throw e;
          this.log(`${service}: ${e.message}`);
        }
      }
    }));
  }

  #poll() {
    // 沒在看的播放器放慢速度。
    if (!this.focused && this.ticks % 4 && !this.failures) return Promise.resolve();
    const fast = this.#reads(['fast']);
    const slow = this.#reads(['slow']);
    const turn = (list, n) => Array.from({ length: Math.min(n, list.length) }, () => list[this.cursor++ % list.length]);
    return this.#run([
      ...this.#reads(['live']),
      ...turn(fast, 4),
      ...(this.ticks % 8 === 0 ? turn(slow, 2) : []),
    ]);
  }

  async #tick() {
    if (this.busy || !this.online) return;
    this.busy = true;
    this.ticks++;
    try {
      const sinceSubscribe = Date.now() - (this.subscribedAt || 0);
      const waiting = this.events && !this.eventsRefused && sinceSubscribe < this.eventGraceMs;
      const allEvented = this.updateMode === 'events';
      // 失敗過一次就改成每秒確認；否則沒有讀取的那幾秒會把失敗次數歸零，永遠不會判定離線。
      if (!allEvented && !waiting) {
        await this.#poll();
      } else if (this.ticks % 15 === 0 || this.failures) {
        await this.#run([['Product', 'Standby', { Value: 'Standby' }]]); // 心跳
      }
      if (this.events && !this.eventsRefused) {
        // 播放中每秒都會有時間事件；太久沒有代表訂閱已失效（例如裝置重新開機）。
        const stalled = allEvented && this.transportState === 'Playing' && Date.now() - this.lastEventAt > 20000;
        if (stalled) await this.#dropSubscriptions();
        // 事件收不到（防火牆）時維持輪詢，每分鐘再試一次訂閱。
        const retry = !allEvented && sinceSubscribe > 60000;
        if (retry) for (const [n, s] of this.subs) if (!s.received) { this.subs.delete(n); s.close(); }
        if (stalled || retry) this.#subscribeAll();
      }
      this.failures = 0;
      if (!this.firmware.version && this.ticks % 30 === 3) await this.#readFirmware();
    } catch (e) {
      if (++this.failures >= 3) this.#goOffline(e);
    } finally {
      this.busy = false;
    }
  }

  /** 下指令後，若該狀態不是由事件更新，就儘快重讀一次。 */
  #nudge() {
    if (this.updateMode === 'events' || this.closed) return;
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = setTimeout(() => this.#run(this.#reads(['live', 'fast'])).catch(() => {}), 200);
  }

  // ---- 狀態 ---------------------------------------------------------------

  #apply(service, next) {
    if (service === 'Playlist' && 'IdArray' in next && this.#isStale(next.IdArray)) {
      next = { ...next };
      delete next.IdArray;
    }
    const current = (this.props[service] ??= {});
    const changed = new Set();
    for (const [k, v] of Object.entries(next)) if (current[k] !== v) { current[k] = v; changed.add(k); }
    if (service === 'Time' && 'Seconds' in next) this.timeAt = Date.now();
    if (!changed.size) return;
    if (changed.has('IdArray')) {
      if (service === 'Playlist') this.#load('playlist', () => this.#loadPlaylist());
      if (service === 'Radio') this.#load('radio', () => this.#loadRadio());
      if (service === 'Pins') this.#load('pins', () => this.#loadPins());
    }
    this.emit('change');
  }

  /**
   * 同一份清單同時只載入一次；載入期間若又變動，結束後再載一次。
   * 連線後的變動先等一下再讀，大量加入曲目時才不會每插入一首就重讀一次。
   */
  async #load(key, fn) {
    if (this.loading[key]) { this.loading[key] = 'again'; return; }
    do {
      this.loading[key] = 'busy';
      if (this.rev[key]) await new Promise((r) => setTimeout(r, 250));
      if (this.closed) return;
      this.loading[key] = 'busy';
      try { await fn(); } catch (e) { this.log(`讀取 ${key} 失敗：${e.message}`); }
      this.rev[key]++;
      this.emit('change');
    } while (this.loading[key] === 'again' && !this.closed);
    this.loading[key] = null;
  }

  playlistIds() { return decodeIdArray(this.prop('Playlist', 'IdArray')).filter(Boolean); }
  radioIds() { return decodeIdArray(this.prop('Radio', 'IdArray')).filter(Boolean); }

  async #readList(service, ids, cache, toValue) {
    const wanted = new Set(ids);
    for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id);
    const missing = ids.filter((id) => !cache.has(id));
    for (let i = 0; i < missing.length; i += 50) {
      const out = await this.#call(service, 'ReadList', { IdList: missing.slice(i, i + 50).join(' ') }, { timeout: 15000 });
      for (const entry of xml.findAll(xml.parse(out.TrackList ?? out.ChannelList), 'Entry')) {
        const id = int(xml.childText(entry, 'Id'));
        if (id) cache.set(id, toValue(entry));
      }
    }
  }

  #loadPlaylist() {
    return this.#readList('Playlist', this.playlistIds(), this.tracks,
      (e) => trackInfo(xml.child(e, 'Metadata')?.text, xml.childText(e, 'Uri')));
  }

  #loadRadio() {
    return this.#readList('Radio', this.radioIds(), this.presets, (e) => trackInfo(xml.child(e, 'Metadata')?.text));
  }

  async #loadPins() {
    const ids = JSON.parse(this.prop('Pins', 'IdArray') || '[]');
    const wanted = ids.filter(Boolean);
    const list = wanted.length ? JSON.parse((await this.#call('Pins', 'ReadList', { Ids: JSON.stringify(wanted) })).List || '[]') : [];
    const byId = new Map(list.map((p) => [p.id, p]));
    this.pins = ids.map((id, index) => ({ id, index, pin: byId.get(id) }))
      .filter((x) => x.id && x.pin)
      .map(({ id, index, pin }) => ({
        id, index, title: String(pin.title || ''), description: String(pin.description || ''), mode: String(pin.mode || ''),
        art: /^https?:\/\//i.test(pin.artworkUri || '') ? pin.artworkUri : '',
      }));
  }

  get sources() {
    const src = this.prop('Product', 'SourceXml');
    if (this._sourceKey !== src) {
      this._sourceKey = src;
      this._sources = xml.findAll(xml.parse(src), 'Source').map((s, index) => ({
        index, name: xml.childText(s, 'Name'), type: xml.childText(s, 'Type'), visible: bool(xml.childText(s, 'Visible') || 'true'),
      }));
    }
    return this._sources || [];
  }

  get sourceIndex() { return int(this.prop('Product', 'SourceIndex')); }
  get sourceType() { return this.sources[this.sourceIndex]?.type || ''; }

  /** 沒有 Transport 服務的舊韌體，改用目前來源自己的服務。 */
  #sourceService() {
    const type = this.sourceType;
    return ['Playlist', 'Radio', 'Receiver'].includes(type) && this.has(type) ? type : null;
  }

  get transportState() {
    return this.prop(this.has('Transport') ? 'Transport' : this.#sourceService(), 'TransportState') || 'Stopped';
  }

  get transport() {
    const state = this.transportState;
    const live = /Playing|Buffering|Waiting/.test(state);
    if (this.has('Transport')) {
      const p = (n) => bool(this.prop('Transport', n));
      return {
        state, live, controllable: true,
        canNext: p('CanSkipNext'), canPrevious: p('CanSkipPrevious'), canRepeat: p('CanRepeat'), canShuffle: p('CanShuffle'),
        canSeek: p('CanSeek'), canPause: p('CanPause'), repeat: p('Repeat'), shuffle: p('Shuffle'),
      };
    }
    const type = this.#sourceService();
    const list = type === 'Playlist';
    return {
      state, live, controllable: Boolean(type),
      canNext: list, canPrevious: list, canRepeat: list, canShuffle: list,
      canSeek: list && int(this.prop('Time', 'Duration')) > 0, canPause: list,
      repeat: list && bool(this.prop('Playlist', 'Repeat')), shuffle: list && bool(this.prop('Playlist', 'Shuffle')),
    };
  }

  get volumeInfo() {
    if (!this.has('Volume')) return null;
    const max = int(this.prop('Volume', 'VolumeMax'), 100) || 100;
    const limit = int(this.prop('Volume', 'VolumeLimit'), max) || max;
    return {
      value: int(this.prop('Volume', 'Volume')), mute: bool(this.prop('Volume', 'Mute')), max, limit: Math.min(limit, max),
      // 換算分貝用：unity 是 0 dB 對應的音量值，step 是每一格的分貝數。
      unity: int(this.prop('Volume', 'VolumeUnity')), step: int(this.prop('Volume', 'VolumeMilliDbPerStep')) / 1000,
    };
  }

  get senderUri() {
    return xml.find(xml.parse(this.prop('Sender', 'Metadata')), 'res')?.text.trim() || '';
  }

  #nowPlaying() {
    const meta = this.prop('Info', 'Metadata');
    const uri = this.prop('Info', 'Uri') || '';
    if (!this._track || this._metaKey !== meta || this._metaUri !== uri) {
      this._metaKey = meta;
      this._metaUri = uri;
      this._track = trackInfo(meta, uri);
    }
    const stream = trackInfo(this.prop('Info', 'Metatext'));
    return { ...this._track, streamTitle: [stream.artist, stream.title].filter(Boolean).join(' – ') };
  }

  snapshot() {
    const d = this.desc || {};
    const modelName = this.prop('Product', 'ModelName') || d.modelName || '';
    const info = (n) => int(this.prop('Info', n));
    return {
      udn: d.udn, location: this.location, host: d.host, online: this.online, error: this.error,
      updateMode: this.updateMode, firmware: this.firmware,
      room: this.prop('Product', 'ProductRoom') || d.friendlyName || '',
      name: this.prop('Product', 'ProductName') || modelName,
      modelName, manufacturer: d.manufacturer || '',
      series: SERIES.find((s) => modelName.toLowerCase().includes(s.toLowerCase())) || '',
      image: this.prop('Product', 'ProductImageHiresUri') || this.prop('Product', 'ProductImageUri') || d.iconUrl || '',
      features: Object.fromEntries(['Transport', 'Volume', 'Playlist', 'Radio', 'Pins', 'Receiver', 'Sender'].map((n) => [n.toLowerCase(), this.has(n)])),
      standby: bool(this.prop('Product', 'Standby')),
      sources: this.sources,
      sourceIndex: this.sourceIndex,
      transport: this.transport,
      volume: this.volumeInfo,
      track: this.#nowPlaying(),
      format: {
        codec: (this.prop('Info', 'CodecName') || '').trim(), lossless: bool(this.prop('Info', 'Lossless')),
        bitRate: info('BitRate'), bitDepth: info('BitDepth'), sampleRate: info('SampleRate'),
      },
      time: { duration: int(this.prop('Time', 'Duration')) || info('Duration'), seconds: int(this.prop('Time', 'Seconds')), at: this.timeAt },
      playlist: { currentId: int(this.prop('Playlist', 'Id')), count: this.playlistIds().length, max: int(this.prop('Playlist', 'TracksMax')) },
      radio: { currentId: int(this.prop('Radio', 'Id')) },
      songcast: {
        senderUri: this.senderUri,
        listeningTo: this.sourceType === 'Receiver' ? this.prop('Receiver', 'Uri') || '' : '',
      },
      rev: { ...this.rev },
    };
  }

  /** 清單內容較大，與 snapshot 分開取用。 */
  lists() {
    const fill = (cache) => (id) => ({ id, ...(cache.get(id) || { title: t('讀取中…') }) });
    return {
      rev: { ...this.rev },
      playlist: this.playlistIds().map(fill(this.tracks)),
      radio: this.radioIds().map(fill(this.presets)),
      pins: this.pins,
    };
  }

  // ---- 控制 ---------------------------------------------------------------

  async #act(service, action, args) {
    const out = await this.#call(service, action, args);
    this.#nudge();
    return out;
  }

  /** 優先用 Transport 服務；沒有的話用目前來源的服務。 */
  async #transportAct(unified, legacy = unified) {
    if (this.has('Transport')) return this.#act('Transport', unified);
    const type = this.#sourceService();
    if (!type) throw fail('目前的音源無法由網路控制播放');
    return this.#act(type, legacy);
  }

  play() { return this.#transportAct('Play'); }
  stop() { return this.#transportAct('Stop'); }
  pause() { return this.transport.canPause ? this.#transportAct('Pause') : this.stop(); }
  togglePlay() { return this.transport.live ? this.pause() : this.play(); }
  next() { return this.#transportAct('SkipNext', 'Next'); }
  previous() { return this.#transportAct('SkipPrevious', 'Previous'); }

  async seek(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds)));
    if (!Number.isFinite(s)) throw fail('播放位置不正確');
    if (this.has('Transport')) {
      const go = (id) => this.#act('Transport', 'SeekSecondAbsolute', { StreamId: int(id), SecondAbsolute: s });
      try { return await go(this.prop('Transport', 'StreamId')); } catch (e) {
        if (e.upnpCode !== 800) throw e;
        return go((await this.#call('Transport', 'StreamInfo')).StreamId); // 剛換曲，快取的還是上一首
      }
    }
    const type = this.#sourceService();
    if (type !== 'Playlist' && type !== 'Radio') throw fail('目前的音源不支援跳轉');
    return this.#act(type, 'SeekSecondAbsolute', { Value: s });
  }

  setRepeat(on) {
    return this.has('Transport') ? this.#act('Transport', 'SetRepeat', { Repeat: Boolean(on) }) : this.#act('Playlist', 'SetRepeat', { Value: Boolean(on) });
  }

  setShuffle(on) {
    return this.has('Transport') ? this.#act('Transport', 'SetShuffle', { Shuffle: Boolean(on) }) : this.#act('Playlist', 'SetShuffle', { Value: Boolean(on) });
  }

  setStandby(on) { return this.#act('Product', 'SetStandby', { Value: Boolean(on) }); }

  async setSource(index) {
    const source = this.sources[Number(index)];
    if (!source) throw fail('找不到這個音源');
    return this.#act('Product', 'SetSourceIndex', { Value: source.index });
  }

  /** 拖曳時會連續呼叫；只送出最新的值，不排隊。cap 是使用者自訂的安全上限。 */
  async setVolume(value, cap = Infinity) {
    const info = this.volumeInfo;
    if (!info) throw fail('這台裝置沒有音量控制');
    const v = Math.round(Number(value));
    if (!Number.isFinite(v)) throw fail('音量數值不正確');
    this.pendingVolume = Math.max(0, Math.min(v, info.limit, cap));
    if (this.volumeBusy) return;
    this.volumeBusy = true;
    try {
      while (this.pendingVolume !== null) {
        const target = this.pendingVolume;
        this.pendingVolume = null;
        await this.#act('Volume', 'SetVolume', { Value: target });
      }
    } finally {
      this.volumeBusy = false;
      this.pendingVolume = null;
    }
  }

  async stepVolume(delta, cap = Infinity) {
    const info = this.volumeInfo;
    if (!info) throw fail('這台裝置沒有音量控制');
    if (delta > 0 && info.value >= Math.min(info.limit, cap)) return;
    await this.#act('Volume', delta > 0 ? 'VolumeInc' : 'VolumeDec');
  }

  setMute(on) { return this.#act('Volume', 'SetMute', { Value: Boolean(on) }); }

  playTrack(id) { return this.#act('Playlist', 'SeekId', { Value: int(id) }); }
  /** 播放佇列；from 為 first 時從第一首開始，否則接續目前的位置。會自動切換到播放佇列音源。 */
  async playPlaylist(from) {
    const ids = this.playlistIds();
    if (!ids.length) throw fail('播放佇列是空的');
    if (from === 'first') return this.playTrack(ids[0]);
    if (this.sourceType !== 'Playlist') await this.setSource(this.sources.find((x) => x.type === 'Playlist')?.index);
    else if (this.transportState === 'Playing') return undefined;
    return this.#act('Playlist', 'Play');
  }

  /** 播放佇列目前的曲目與秒數；不是在播放佇列就回傳 null。 */
  get queuePosition() {
    if (this.sourceType !== 'Playlist' || this.transportState !== 'Playing') return null;
    const uri = this.tracks.get(int(this.prop('Playlist', 'Id')))?.uri;
    return uri ? { uri, seconds: int(this.prop('Time', 'Seconds')) } : null;
  }

  /**
   * 回到先前記下的位置。LINN 待機後只記得曲目、不記得秒數，所以會從頭播放；
   * 只有同一首又從頭開始時才跳轉，避免蓋掉使用者自己選的曲目或位置。
   * 這裡直接向裝置讀取，因為剛開始播放時快取的 StreamId 可能還是上一段的。
   * @returns 是否有跳轉
   */
  async restoreQueuePosition({ uri, seconds }) {
    const id = int((await this.#call('Playlist', 'Id')).Value);
    const playing = (await this.#call('Playlist', 'Read', { Id: id })).Uri;
    const now = await this.#call('Time', 'Time');
    const duration = int(now.Duration);
    if (playing !== uri || int(now.Seconds) > 10 || seconds <= 10 || (duration && seconds >= duration - 5)) return false;
    if (!this.has('Transport')) {
      await this.#act('Playlist', 'SeekSecondAbsolute', { Value: seconds });
      return true;
    }
    const stream = await this.#call('Transport', 'StreamInfo');
    if (!bool(stream.CanSeek)) throw fail('這個曲目不支援跳轉');
    await this.#act('Transport', 'SeekSecondAbsolute', { StreamId: int(stream.StreamId), SecondAbsolute: seconds });
    return true;
  }

  async removeTrack(id) {
    await this.#call('Playlist', 'DeleteId', { Value: int(id) });
    this.replaced.set(int(id), Date.now());
    await this.#refreshQueue();
  }

  /** 變更佇列後直接讀回新的清單，不等輪詢。 */
  async #refreshQueue() {
    this.moves++;
    await this.#read('Playlist', 'IdArray', { Array: 'IdArray' }).catch((e) => this.log(e.message));
    this.#nudge();
  }

  async clearPlaylist() {
    await this.#call('Playlist', 'DeleteAll');
    await this.#refreshQueue();
  }

  /** 含有剛被刪除或取代的代號，就是變更完成前的清單，畫面不能退回去。 */
  #isStale(array) {
    const now = Date.now();
    for (const [id, at] of this.replaced) if (now - at > STALE_MS) this.replaced.delete(id);
    return this.replaced.size > 0 && decodeIdArray(array).some((id) => this.replaced.has(id));
  }

  /**
   * 把曲目移到 afterId 之後(0 = 最前面）。Playlist:1 沒有 Move，改為插入再刪除，曲目的代號會跟著改變。
   * 完成時 lists() 已經是新的順序；拒絕事件訂閱的播放器（例如在其他網段）要是等輪詢，下一次移動會用到舊代號。
   * @returns { 舊代號: 新代號 }
   */
  async moveTrack(id, afterId) {
    [id, afterId] = [int(id), int(afterId)];
    const renamed = {};
    const known = new Map(this.tracks);
    this.moves++;
    try {
      if (this.svc('Playlist')?.version >= 2) await this.#call('Playlist', 'Move', { Value: id, AfterId: afterId });
      else if (id === int((await this.#call('Playlist', 'Id')).Value)) await this.#moveAround(id, afterId, renamed); // 輪詢的值可能過時，直接問
      else await this.#reinsert(id, afterId, renamed);
    } finally {
      for (const [old, now] of Object.entries(renamed)) if (known.has(int(old))) this.tracks.set(now, known.get(int(old))); // 曲名不必重讀
      await this.#refreshQueue();
    }
    return renamed;
  }

  /** @returns 曲目的新代號，也記在 renamed */
  async #reinsert(id, afterId, renamed) {
    const { Uri, Metadata } = await this.#call('Playlist', 'Read', { Id: id });
    const now = int((await this.#call('Playlist', 'Insert', { AfterId: afterId, Uri, Metadata })).NewId);
    await this.#call('Playlist', 'DeleteId', { Value: id });
    this.replaced.set(id, Date.now());
    renamed[id] = now;
    return now;
  }

  /** 刪除正在播放的曲目會中斷播放，所以改成把它和目的地之間的曲目搬到另一側，結果的順序相同。 */
  async #moveAround(id, afterId, renamed) {
    const ids = decodeIdArray((await this.#call('Playlist', 'IdArray')).Array).filter(Boolean);
    const from = ids.indexOf(id);
    const to = afterId ? ids.indexOf(afterId) : -1;
    if (from < 0 || (afterId && to < 0)) throw fail('播放佇列剛剛變更過，請再試一次');
    const between = to > from ? ids.slice(from + 1, to + 1) : ids.slice(to + 1, from);
    if (between.length > MOVE_AROUND_LIMIT && !this.transport.live) return this.#reinsert(id, afterId, renamed);
    if (between.length > MOVE_AROUND_LIMIT) throw fail('這台播放器無法把正在播放的曲目一次移動超過 {0} 首的距離', MOVE_AROUND_LIMIT);
    let after = to > from ? ids[from - 1] ?? 0 : id;
    for (const other of between) after = await this.#reinsert(other, after, renamed);
  }

  /**
   * 加入曲目。mode:end 加到最後、next 接著播、now 插入並立即播放、replace 取代整個佇列並播放。
   * @param tracks [{ uri, metadata }]
   */
  async addTracks(tracks, mode = 'end') {
    const list = tracks.filter((t) => /^https?:\/\//i.test(t.uri || ''));
    if (!list.length) throw fail('沒有可播放的曲目');
    return this.#insert(list, mode);
  }

  /** 佇列目前的曲目與完整的中繼資料，供儲存。直接向裝置讀取，不用快取。 */
  async queueTracks() {
    if (!this.has('Playlist')) throw fail('這台裝置沒有播放佇列');
    const ids = decodeIdArray((await this.#call('Playlist', 'IdArray')).Array).filter(Boolean);
    const found = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const out = await this.#call('Playlist', 'ReadList', { IdList: ids.slice(i, i + 50).join(' ') }, { timeout: 15000 });
      for (const e of xml.findAll(xml.parse(out.TrackList), 'Entry')) {
        found.set(int(xml.childText(e, 'Id')), { uri: xml.childText(e, 'Uri'), metadata: xml.child(e, 'Metadata')?.text || '' });
      }
    }
    return ids.flatMap((id) => found.get(id) ?? []); // 讀取途中被移除的曲目就略過
  }

  /** 放回先前存下的曲目。內容來自播放器自己，所以也接受 TIDAL、Qobuz 等不是 http 的位址。 */
  async restoreQueue(tracks, mode) {
    if (!tracks.length) throw fail('沒有可播放的曲目');
    return this.#insert(tracks, mode);
  }

  async #insert(list, mode) {
    if (!this.has('Playlist')) throw fail('這台裝置沒有播放佇列');
    if (mode === 'replace') await this.#call('Playlist', 'DeleteAll');
    // 直接向裝置讀取目前清單，避免事件延遲造成 AfterId 失效。
    const ids = decodeIdArray((await this.#call('Playlist', 'IdArray')).Array).filter(Boolean);
    const current = int((await this.#call('Playlist', 'Id')).Value);
    const afterCurrent = mode === 'next' || mode === 'now';
    let after = afterCurrent && ids.includes(current) ? current : ids.at(-1) ?? 0;
    let first = 0;
    let added = 0;
    for (const t of list) {
      try {
        after = int((await this.#call('Playlist', 'Insert', { AfterId: after, Uri: t.uri, Metadata: t.metadata || '' }, { timeout: 10000 })).NewId);
      } catch (e) {
        if (e.upnpCode !== 801) throw e;
        if (!added) throw fail('播放佇列已滿');
        break;
      }
      first ||= after;
      added++;
    }
    if (mode === 'now' || mode === 'replace') await this.#call('Playlist', 'SeekId', { Value: first });
    await this.#refreshQueue();
    return { added, total: list.length };
  }

  async playRadio(id) {
    const preset = this.presets.get(int(id));
    if (!preset) throw fail('找不到這個電台');
    await this.#call('Radio', 'SetId', { Value: int(id), Uri: preset.uri });
    return this.#act('Radio', 'Play');
  }

  // ---- 播放電腦的聲音 -----------------------------------------------------

  /** 記下電台目前的設定與音源，之後才能還原。 */
  async radioState() {
    if (!this.has('Radio')) throw fail('這台播放器不支援播放電腦的聲音');
    const channel = await this.#call('Radio', 'Channel');
    return { source: this.sourceIndex, id: int((await this.#call('Radio', 'Id')).Value), uri: channel.Uri || '', metadata: channel.Metadata || '' };
  }

  /** 播放任意串流，不會動到播放佇列。 */
  async playStream(uri, metadata) {
    await this.#call('Radio', 'SetChannel', { Uri: uri, Metadata: metadata });
    return this.#act('Radio', 'Play');
  }

  /** 結束串流並還原；path 用來確認播放器還在播我們的串流，不是的話只把電台頻道換回來。 */
  async endStream(path, { source, id, uri, metadata }) {
    const now = await this.#call('Radio', 'Channel');
    if (!(now.Uri || '').endsWith(path)) return;
    const index = int((await this.#call('Product', 'SourceIndex')).Value);
    const ours = this.sources[index]?.type === 'Radio' && !bool((await this.#call('Product', 'Standby')).Value);
    if (!ours) return; // 已經切到別的音源或待機；現在改電台設定會把它喚醒或搶走音源
    await this.#call('Radio', 'Stop');
    if (id && uri) await this.#call('Radio', 'SetId', { Value: id, Uri: uri });
    else await this.#call('Radio', 'SetChannel', { Uri: uri, Metadata: metadata });
    if (source !== index) await this.#call('Product', 'SetSourceIndex', { Value: source });
    this.#nudge();
  }

  // ---- 用 Songcast 播放電腦的聲音 ------------------------------------------

  /** 記下目前的音源與 Songcast 來源，之後才能還原。 */
  async receiverState() {
    if (!this.has('Receiver') || !this.sources.some((s) => s.type === 'Receiver')) throw fail('這台播放器不支援 Songcast');
    const sender = await this.#call('Receiver', 'Sender');
    return { source: int((await this.#call('Product', 'SourceIndex')).Value), uri: sender.Uri || '', metadata: sender.Metadata || '' };
  }

  /** 切到 Songcast 音源並接收這台電腦。 */
  async playSongcast(uri, metadata) {
    const receiver = this.sources.find((s) => s.type === 'Receiver');
    if (this.sourceIndex !== receiver.index) await this.#call('Product', 'SetSourceIndex', { Value: receiver.index });
    await this.#call('Receiver', 'SetSender', { Uri: uri, Metadata: metadata });
    return this.#act('Receiver', 'Play');
  }

  /** 結束並還原；播放器已經改聽別的來源、換了音源或待機時不去動它。 */
  async endSongcast(uri, { source, uri: before, metadata }) {
    const now = await this.#call('Receiver', 'Sender');
    if ((now.Uri || '') !== uri) return;
    const index = int((await this.#call('Product', 'SourceIndex')).Value);
    const ours = this.sources[index]?.type === 'Receiver' && !bool((await this.#call('Product', 'Standby')).Value);
    if (!ours) return;
    if (before) {
      // 設定非空的來源會順便切到 Songcast 音源，所以先換回原本的來源，最後才切回原本的音源。
      await this.#call('Receiver', 'Stop');
      await this.#call('Receiver', 'SetSender', { Uri: before, Metadata: metadata });
      if (source !== index) await this.#call('Product', 'SetSourceIndex', { Value: source });
      else await this.#call('Receiver', 'Play');
    } else {
      // 先切回原本的音源（Songcast 會自己停止並離開），再清掉這台電腦的位址；清空不會切換音源。
      if (source !== index) await this.#call('Product', 'SetSourceIndex', { Value: source });
      else await this.#call('Receiver', 'Stop');
      await this.#call('Receiver', 'SetSender', { Uri: '', Metadata: '' });
    }
    this.#nudge();
  }

  invokePin(index) { return this.#act('Pins', 'InvokeIndex', { Index: int(index) }); }

  /** Songcast：跟著另一台 DS 播放。 */
  async joinSongcast(sender) {
    const uri = sender.senderUri;
    if (!uri) throw fail('來源裝置沒有開啟 Songcast 傳送功能');
    await this.#call('Receiver', 'SetSender', { Uri: uri, Metadata: sender.prop('Sender', 'Metadata') });
    return this.#act('Receiver', 'Play');
  }

  async leaveSongcast() {
    await this.#call('Receiver', 'Stop').catch(() => {});
    const playlist = this.sources.find((s) => s.type === 'Playlist');
    if (playlist) await this.setSource(playlist.index);
  }
}

module.exports = { LinnDevice, decodeIdArray };
