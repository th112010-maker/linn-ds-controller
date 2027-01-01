'use strict';
const { EventEmitter } = require('node:events');
const { Discovery } = require('./discovery');
const { EventServer } = require('./gena');
const { LinnDevice } = require('./device');
const { MediaServer } = require('./mediaserver');
const { Cast } = require('./caster');
const { fetchDescription, isRenderer, isMediaServer, isLinn } = require('./upnp');
const { expandRanges } = require('./ranges');
const { fail, msg } = require('./i18n');

// 允許由介面呼叫的裝置指令。
const COMMANDS = new Set([
  'play', 'pause', 'stop', 'togglePlay', 'next', 'previous', 'seek', 'setRepeat', 'setShuffle', 'setStandby', 'setSource',
  'playTrack', 'removeTrack', 'clearPlaylist', 'moveTrack', 'playRadio', 'invokePin', 'leaveSongcast',
]);

/** 整合搜尋、裝置與音樂伺服器。事件：devices、servers、scan。 */
class Controller extends EventEmitter {
  constructor(settings, { log = () => {}, deviceOptions = {}, discoveryOptions = {}, casterOptions = {}, multicast = true } = {}) {
    super();
    Object.assign(this, { settings, log, deviceOptions, discoveryOptions, multicast });
    this.devices = new Map();
    this.servers = new Map();
    this.pending = new Map();
    this.seen = new Map();
    this.events = new EventServer();
    this.discovery = new Discovery({ log });
    this.caster = new Cast({ log, ...casterOptions });
    this.caster.on('change', () => this.emit('cast', this.caster.state));
    this.progress = { running: false, done: 0, total: 0, found: 0, message: '' };
    this.discovery.on('location', (url) => this.addLocation(url).catch((e) => log(`${url}: ${e.message}`)));
    this.discovery.on('byebye', (udn) => {
      const d = this.devices.get(udn);
      if (d?.online) d.relocate(d.location);
    });
  }

  async start() {
    try {
      await this.events.start(this.settings.get('eventPort'));
    } catch (e) {
      this.log(`事件埠無法使用(${e.message}),改用自動配置`);
      this.events = new EventServer();
      await this.events.start(0);
    }
    const restoring = Promise.allSettled(this.settings.get('known').map((k) => this.#restore(k)));
    if (this.multicast) {
      this.discovery.start();
      this.searchTimer = setInterval(() => this.discovery.search(), 60000);
    }
    if (this.settings.get('scanOnStart') && this.settings.get('scanRanges').length) {
      // 先連好上次用過的播放器再掃描，免得播放器同時應付兩邊而逾時；最多等 4 秒。
      Promise.race([restoring, new Promise((r) => setTimeout(r, 4000))]).then(() => (this.stopped ? null : this.scan())).catch((e) => this.log(e.message));
    }
  }

  /** 上次用過的裝置直接連線，不必等搜尋；暫時連不上就稍後再試。 */
  async #restore(known, attempt = 0) {
    if (this.stopped || !this.settings.get('known').some((k) => k.udn === known.udn && k.location === known.location)) return;
    if (this.devices.has(known.udn) || this.servers.has(known.udn)) return;
    try {
      await this.addLocation(known.location, { force: true });
    } catch (e) {
      this.log(`${known.location}: ${e.message}`);
      if (attempt < 30) setTimeout(() => this.#restore(known, attempt + 1), 20000).unref();
    }
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.searchTimer);
    this.scanAbort?.abort();
    this.discovery.stop();
    await this.caster.stop();
    await Promise.all([...this.devices.values()].map((d) => d.close()));
    this.events.stop();
  }

  /** 由描述檔網址加入裝置。重複的公告會被合併。 */
  addLocation(url, { force = false } = {}) {
    if (this.pending.has(url)) return this.pending.get(url);
    // SSDP 會反覆公告；剛處理過的位址略過。
    if (!force && Date.now() - (this.seen.get(url) || 0) < 30000) return Promise.resolve(null);
    this.seen.set(url, Date.now());
    const job = this.#add(url, force).finally(() => this.pending.delete(url));
    this.pending.set(url, job);
    return job;
  }

  async #add(url, force) {
    const desc = await fetchDescription(url);
    if (!desc.udn) throw fail('裝置沒有提供識別碼');
    if (isRenderer(desc)) {
      if (!force && !isLinn(desc) && this.settings.get('linnOnly')) return null;
      let device = this.devices.get(desc.udn);
      if (!device) {
        device = new LinnDevice(url, { events: this.events, log: this.log, ...this.deviceOptions });
        this.devices.set(desc.udn, device);
        device.on('change', () => this.emit('devices'));
        await device.connect(desc);
      } else if (device.location !== url || !device.online) {
        await device.relocate(url);
      }
      this.#remember(desc, 'renderer');
      return { kind: 'renderer', udn: desc.udn, name: device.snapshot().room };
    }
    if (isMediaServer(desc)) {
      // 伺服器會反覆公告；沿用同一個物件，已讀取的分類與曲目清單才不會白費。
      const known = this.servers.get(desc.udn);
      if (known) known.desc = desc; else this.servers.set(desc.udn, new MediaServer(desc));
      this.#remember(desc, 'server');
      this.emit('servers');
      return { kind: 'server', udn: desc.udn, name: desc.friendlyName };
    }
    return null;
  }

  #remember(desc, kind) {
    const list = this.settings.get('known');
    if (list.some((k) => k.udn === desc.udn && k.location === desc.location)) return;
    this.settings.update({ known: [...list.filter((k) => k.udn !== desc.udn), { udn: desc.udn, location: desc.location, kind }] });
  }

  async forget(udn) {
    const device = this.devices.get(udn);
    this.devices.delete(udn);
    this.servers.delete(udn);
    this.settings.update({ known: this.settings.get('known').filter((k) => k.udn !== udn) });
    this.emit('devices');
    this.emit('servers');
    await device?.close();
  }

  // ---- 搜尋 ---------------------------------------------------------------

  get scanState() { return { ...this.progress, message: String(this.progress.message) }; }

  #scanUpdate(patch) { Object.assign(this.progress, patch); this.emit('scan'); }

  async scan() {
    if (this.progress.running) return this.scanState;
    const hosts = expandRanges(this.settings.get('scanRanges'));
    this.seen.clear();
    if (this.multicast) this.discovery.search();
    if (!hosts.length) {
      this.#scanUpdate({ message: msg('已搜尋本機網段。播放器在其他網段時，請到設定加入該網段。') });
      return this.scanState;
    }
    this.scanAbort = new AbortController();
    this.#scanUpdate({ running: true, done: 0, total: 0, found: 0, message: '' });
    try {
      const r = await this.discovery.scan(hosts, {
        linnPort: this.settings.get('linnPort'), ...this.discoveryOptions, signal: this.scanAbort.signal,
        onProgress: (p) => this.#scanUpdate(p),
      });
      let message = r.cancelled ? msg('已停止掃描') : msg('掃描完成：{0} 個位址，找到 {1} 台裝置', r.hosts, r.found.length);
      if (r.unidentified.length) {
        message = msg('{0}。{1} 像是 LINN 但讀不到識別碼，可能有其他控制系統佔用連線，請稍後再掃描', message, r.unidentified);
      }
      this.#scanUpdate({ running: false, message, found: r.found.length });
    } catch (e) {
      this.#scanUpdate({ running: false, message: msg('{0}', e) });
    }
    return this.scanState;
  }

  cancelScan() { this.scanAbort?.abort(); }

  async addManual(text) {
    const urls = await this.discovery.resolveManual(text, { linnPort: this.settings.get('linnPort'), ...this.discoveryOptions });
    const added = [];
    for (const url of urls) {
      const r = await this.addLocation(url, { force: true });
      if (r) added.push(r);
    }
    if (!added.length) throw fail('這個位址不是支援的播放器或音樂伺服器');
    return added;
  }

  // ---- 控制 ---------------------------------------------------------------

  device(udn) {
    const d = this.devices.get(udn);
    if (!d) throw fail('找不到這台播放器');
    return d;
  }

  /** 目前正在操作的播放器（含代管音量的裝置）更新較頻繁，其餘放慢。 */
  focus(udn) {
    const volume = this.devices.has(udn) ? this.volumeDevice(udn) : null;
    for (const d of this.devices.values()) d.focused = d.udn === udn || d === volume;
  }

  server(udn) {
    const s = this.servers.get(udn);
    if (!s) throw fail('找不到這台音樂伺服器');
    return s;
  }

  /** 沒有音量控制的 DS，改用同一個房間裡唯一有音量控制的裝置（例如網路前級）。 */
  volumeDevice(udn) {
    const d = this.device(udn);
    if (d.has('Volume')) return d;
    const room = d.prop('Product', 'ProductRoom');
    const mates = [...this.devices.values()].filter((x) => x !== d && x.online && x.has('Volume') && room && x.prop('Product', 'ProductRoom') === room);
    return mates.length === 1 ? mates[0] : null;
  }

  async command(udn, name, args = []) {
    const d = this.#onlineDevice(udn);
    if (name === 'setVolume' || name === 'stepVolume' || name === 'setMute') {
      const v = this.volumeDevice(udn);
      if (!v) throw fail('這台播放器沒有音量控制，請使用擴大機調整');
      return name === 'setMute' ? v.setMute(args[0]) : v[name](args[0], this.settings.get('volumeCap'));
    }
    if (name === 'joinSongcast') return d.joinSongcast(this.device(args[0]));
    if (!COMMANDS.has(name)) throw fail('未知的指令：{0}', name);
    return d[name](...args);
  }

  /** 把電腦的聲音送到播放器。待機時先喚醒，並調回待機前的音量（LINN 喚醒時會改成預設值）。 */
  async castStart(udn) {
    const d = this.#onlineDevice(udn);
    const { standby } = d.snapshot();
    // Songcast 延遲低；舊機種沒有 Songcast 音源時改當成網路電台播放。
    const songcast = this.settings.get('castMode') === 'songcast' && d.has('Receiver') && d.sources.some((s) => s.type === 'Receiver');
    await this.caster.start(d, {
      mode: songcast ? 'songcast' : 'radio',
      latencyMs: this.settings.get('songcastLatency'),
      port: this.settings.get('castPort'),
      prepare: async () => {
        if (!standby) return;
        const v = this.volumeDevice(udn);
        const before = v?.volumeInfo.value;
        await d.setStandby(false);
        await new Promise((r) => setTimeout(r, this.wakeMs ?? 2500));
        if (v) await v.setVolume(before, this.settings.get('volumeCap'));
      },
    }).catch(async (e) => {
      if (standby) await d.setStandby(true).catch(() => {}); // 沒成功就別讓它醒著
      throw e;
    });
  }

  snapshot(udn) {
    const d = this.devices.get(udn);
    if (!d?.desc) return null;
    const s = d.snapshot();
    const v = this.volumeDevice(udn);
    if (v && v !== d) s.volume = { ...v.volumeInfo, via: v.snapshot().name };
    if (s.volume) s.volume.limit = Math.min(s.volume.limit, this.settings.get('volumeCap'));
    return s;
  }

  /** 依房間排序；「這台電腦」固定在最後。 */
  deviceList() {
    return [...this.devices.keys()].map((u) => this.snapshot(u)).filter(Boolean)
      .sort((a, b) => Boolean(a.local) - Boolean(b.local) || a.room.localeCompare(b.room, 'zh-Hant') || a.name.localeCompare(b.name));
  }

  serverList() {
    return [...this.servers.values()].map((s) => s.snapshot()).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  }

  #onlineDevice(udn) {
    const d = this.device(udn);
    if (!d.online) throw fail('播放器目前離線');
    return d;
  }

  queueTracks(udn) { return this.#onlineDevice(udn).queueTracks(); }

  /** mode：replace 取代目前的佇列並播放、end 加到最後 */
  restoreQueue(udn, tracks, mode) { return this.#onlineDevice(udn).restoreQueue(tracks, mode === 'replace' ? 'replace' : 'end'); }

  /** 把音樂庫項目送到播放器；資料夾會展開成其中的曲目。 */
  async enqueue(deviceUdn, serverUdn, items, mode) {
    const device = this.device(deviceUdn);
    const tracks = [];
    let limited = false;
    for (const item of items) {
      if (!item.isContainer) { tracks.push(item); continue; }
      const found = await this.server(serverUdn).tracksIn(item.id);
      tracks.push(...found.tracks);
      limited ||= found.limited;
    }
    if (!tracks.length) throw fail('這個資料夾裡沒有可直接播放的曲目');
    return { ...await device.addTracks(tracks, mode), limited };
  }
}

module.exports = { Controller };
