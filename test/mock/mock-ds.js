'use strict';
// 模擬 LINN DS/DSM:OpenHome 服務、GENA 事件與 LPEC 問候訊息。供自動測試與離線試用。
const http = require('node:http');
const net = require('node:net');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const xml = require('../../src/core/xml');
const { request } = require('../../src/core/http');

const encodeIds = (ids) => { const b = Buffer.alloc(ids.length * 4); ids.forEach((id, i) => b.writeUInt32BE(id, i * 4)); return b.toString('base64'); };
const didl = ({ title, artist = '', album = '', uri, duration = 0, art = '' }) => '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
  + `<item id="1" parentID="0" restricted="1"><dc:title>${xml.escape(title)}</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class>`
  + `<upnp:artist>${xml.escape(artist)}</upnp:artist><upnp:album>${xml.escape(album)}</upnp:album>${art ? `<upnp:albumArtURI>${xml.escape(art)}</upnp:albumArtURI>` : ''}`
  + `<res protocolInfo="http-get:*:audio/flac:*" duration="${new Date(duration * 1000).toISOString().slice(11, 19)}">${xml.escape(uri)}</res></item></DIDL-Lite>`;

const SONGS = [
  ['Blue in Green', 'Miles Davis', 'Kind of Blue', 337], ['So What', 'Miles Davis', 'Kind of Blue', 562], ['月光', '鄧麗君 & 樂隊', '淡淡幽情', 210],
].map(([title, artist, album, duration], i) => ({ title, artist, album, duration, uri: `http://10.0.0.9/music/${i + 1}.flac` }));

class MockDS {
  /**
   * @param o.transport false = 沒有 Transport 服務的舊韌體
   * @param o.firmware  LINN 自家服務回報的韌體版本；空字串 = 沒有這個服務
   * @param o.image     產品照片網址
   * @param o.volume    false = 沒有音量控制的 DS
   * @param o.stream    false = 收到串流網址也連不上（例如被防火牆擋住）
   * @param o.songcast  false = 沒有 Songcast 音源
   * @param o.dropFrame Songcast 第一次收到這個編號的封包時當作漏收，要求補送
   * @param o.events    'accept' | 'refuse'(回 412,如同跨網段的真機)| 'silent'(接受但從不送達)
   */
  constructor(o = {}) {
    this.o = { room: '客廳', model: 'Klimax DSM', manufacturer: 'Linn Products Ltd', transport: true, volume: true, firmware: '4.117.592', image: '', playlistVersion: 1, events: 'accept', host: '127.0.0.1', id: '01', ...o };
    this.udn = `4c494e4e-0026-0f21-0000-0000000000${this.o.id}`;
    this.calls = [];
    this.subs = new Map();
    this.nextId = 10;
    this.tracks = SONGS.map((s) => ({ id: this.nextId++, uri: s.uri, metadata: didl(s), duration: s.duration }));
    this.presets = [{ id: 1, uri: 'http://radio/1', metadata: didl({ title: 'Radio Paradise', uri: 'http://radio/1' }) }, { id: 2, uri: 'http://radio/2', metadata: didl({ title: 'BBC Radio 3', uri: 'http://radio/2' }) }];
    this.pins = [{ id: 7, mode: 'tidal', type: 'playlist', uri: 'x://', title: '晨間爵士', description: 'TIDAL 播放清單', artworkUri: '', shuffle: false }];
    this.sources = [['Playlist', 'Playlist', true], ['Radio', 'Radio', true], ['Songcast', 'Receiver', true], ['Phono', 'Analog', true], ['Hidden', 'Digital', false]];
    if (this.o.songcast === false) this.sources = this.sources.filter(([, type]) => type !== 'Receiver'); // 沒有 Songcast 音源的舊機種
    this.s = { standby: false, source: 0, state: 'Stopped', volume: 40, mute: false, repeat: false, shuffle: false, id: this.tracks[0].id, seconds: 0, radioId: 0, channel: null, trackCount: 1, senderUri: '' };
    this.server = http.createServer((q, r) => this.#http(q, r));
    this.sockets = new Set();
    this.lpec = net.createServer((c) => {
      this.sockets.add(c);
      c.on('close', () => this.sockets.delete(c)).on('error', () => {});
      c.write(`ALIVE Ds ${this.udn}\r\nALIVE MediaRenderer ${this.udn.slice(0, -2)}71\r\n`);
    });
  }

  get services() {
    const v = { Product: 4, Info: 1, Time: 1, Playlist: this.o.playlistVersion, Radio: 2, Receiver: 1, Sender: 2, Pins: 1 };
    if (this.o.transport) v.Transport = 1;
    if (this.o.volume) v.Volume = 4;
    return v;
  }

  get location() { return `http://${this.o.host}:${this.port}/${this.udn}/Upnp/device.xml`; }

  async start(port = 0, lpecPort = 0) {
    await new Promise((r) => this.server.listen(port, this.o.host, r));
    await new Promise((r) => this.lpec.listen(lpecPort, this.o.host, r));
    this.port = this.server.address().port;
    this.lpecPort = this.lpec.address().port;
    this.clock = setInterval(() => { if (this.s.state === 'Playing') { this.s.seconds++; this.#changed(); } }, 1000);
    return this;
  }

  async stop() {
    clearInterval(this.clock);
    this.hangUp();
    for (const c of this.sockets) c.destroy();
    this.server.closeAllConnections();
    await Promise.all([new Promise((r) => this.server.close(r)), new Promise((r) => this.lpec.close(r))]);
  }

  set(patch) { Object.assign(this.s, patch); this.#changed(); }

  #now() {
    if (this.sources[this.s.source][1] === 'Radio' && this.s.channel) return this.s.channel;
    if (this.sources[this.s.source][1] === 'Radio') return this.presets.find((p) => p.id === this.s.radioId);
    return this.sources[this.s.source][1] === 'Playlist' ? this.tracks.find((t) => t.id === this.s.id) : undefined;
  }

  /** 各服務目前的事件變數。 */
  vars() {
    const { s } = this;
    const type = this.sources[s.source][1];
    const now = this.#now();
    const only = (t) => (type === t ? s.state : 'Stopped');
    return {
      Product: {
        ProductRoom: this.o.room, ProductName: this.o.model, ModelName: this.o.model, ProductImageUri: this.o.image, ProductImageHiresUri: this.o.image, Standby: s.standby, SourceIndex: s.source,
        SourceXml: `<SourceList>${this.sources.map(([n, t, v]) => `<Source><Name>${n}</Name><Type>${t}</Type><Visible>${v}</Visible><SystemName>${n}</SystemName></Source>`).join('')}</SourceList>`,
      },
      Volume: { Volume: s.volume, Mute: s.mute, VolumeMax: 100, VolumeLimit: 80, VolumeUnity: 80, VolumeMilliDbPerStep: 1024 },
      Info: { TrackCount: s.trackCount, DetailsCount: s.trackCount, MetatextCount: 0, Uri: now?.uri || '', Metadata: now?.metadata || '', Duration: now?.duration || 0, BitRate: 1411000, BitDepth: 16, SampleRate: 44100, Lossless: true, CodecName: 'FLAC', Metatext: '' },
      Time: { TrackCount: s.trackCount, Duration: now?.duration || 0, Seconds: s.seconds },
      Transport: { TransportState: s.state, CanSkipNext: type === 'Playlist', CanSkipPrevious: type === 'Playlist', CanRepeat: true, CanShuffle: true, StreamId: s.trackCount, CanSeek: type === 'Playlist', CanPause: type === 'Playlist', Repeat: s.repeat, Shuffle: s.shuffle },
      Playlist: { TransportState: only('Playlist'), Repeat: s.repeat, Shuffle: s.shuffle, Id: s.id, IdArray: encodeIds(this.tracks.map((t) => t.id)), TracksMax: 1000 },
      Radio: { TransportState: only('Radio'), Id: s.radioId, IdArray: encodeIds([...this.presets.map((p) => p.id), 0, 0]) },
      Receiver: { TransportState: only('Receiver'), Uri: s.senderUri, Metadata: s.senderMetadata || '' },
      Sender: { Metadata: didl({ title: this.o.room, uri: `ohz://239.255.255.250:51972/${this.udn}` }) },
      Pins: { IdArray: JSON.stringify([...this.pins.map((p) => p.id), 0, 0]) },
    };
  }

  #play(patch = {}) {
    const track = 'id' in patch || 'radioId' in patch || 'source' in patch;
    Object.assign(this.s, patch, { state: 'Playing', standby: false });
    if (track) { this.s.seconds = 0; this.s.trackCount++; }
  }

  /** 真的連到串流網址，像真機一樣一直收到切換音源為止。 */
  #listen() {
    const { channel } = this.s;
    this.hangUp();
    if (!channel || this.o.stream === false) return;
    const q = http.get(channel.uri, { agent: false, localAddress: this.o.host }, (res) => {
      this.heard = { status: res.statusCode, type: res.headers['content-type'], bytes: 0, head: Buffer.alloc(0), loud: 0 };
      const { heard } = this;
      res.on('data', (c) => {
        if (heard.head.length < 44) heard.head = Buffer.concat([heard.head, c]).subarray(0, 44);
        else for (let i = (3 - ((heard.bytes - 44) % 3)) % 3; i + 2 < c.length; i += 3) heard.loud = Math.max(heard.loud, Math.abs(c.readIntLE(i, 3)) >> 8);
        heard.bytes += c.length;
      }).on('error', () => {});
    });
    q.on('error', () => {});
    this.tuner = q;
  }

  /** 真的用 Songcast 收聲音：像真機一樣每 300 毫秒送 Join，收到聲音後改成每 2.5 秒送 Listen。 */
  #join() {
    this.hangUp();
    const m = /^ohu:\/\/([\d.]+):(\d+)$/.exec(this.s.senderUri || '');
    if (!m || this.o.stream === false) return;
    const [, host, port] = m;
    const socket = dgram.createSocket('udp4');
    const heard = { mode: 'songcast', frames: 0, bytes: 0, loud: 0, resent: [], halt: false, track: null, first: 0, last: -1, gaps: 0 };
    this.heard = heard;
    const send = (type, body = Buffer.alloc(0)) => {
      const h = Buffer.alloc(8);
      h.write('Ohm ', 0, 'latin1'); h[4] = 1; h[5] = type; h.writeUInt16BE(8 + body.length, 6);
      socket.send(Buffer.concat([h, body]), Number(port), host);
    };
    const tuner = { socket, timer: null, leave: () => send(2) };
    const every = (ms, type) => { clearInterval(tuner.timer); tuner.timer = setInterval(() => send(type), ms); send(type); };
    socket.on('message', (msg) => {
      if (msg.toString('latin1', 0, 4) !== 'Ohm ' || msg.readUInt16BE(6) !== msg.length) return;
      if (msg[5] === 4) {
        const u = msg.readUInt32BE(12); const d = msg.readUInt32BE(16);
        heard.track = { uri: msg.toString('utf8', 20, 20 + u), metadata: msg.toString('utf8', 20 + u, 20 + u + d) };
      }
      if (msg[5] !== 3) return;
      const a = msg.subarray(8);
      const flags = a[1]; const samples = a.readUInt16BE(2); const frame = a.readUInt32BE(4);
      Object.assign(heard, { latency: a.readUInt32BE(12), rate: a.readUInt32BE(36), bits: a[46], channels: a[47], lossless: Boolean(flags & 2), codec: a.toString('latin1', 50, 50 + a[49]) });
      if (flags & 1) { heard.halt = true; return; }
      if (flags & 8) { heard.resent.push(frame); return; }
      if (this.o.dropFrame === frame && !heard.dropped) {
        heard.dropped = true;
        const b = Buffer.alloc(8); b.writeUInt32BE(1, 0); b.writeUInt32BE(frame, 4);
        send(7, b);
        return;
      }
      if (!heard.frames) { heard.first = Date.now(); every(2500, 1); }
      if (heard.last >= 0 && frame !== heard.last + 1 && !(this.o.dropFrame === heard.last + 1)) heard.gaps++;
      heard.last = frame;
      heard.frames++;
      const audio = a.subarray(50 + a[49]);
      heard.samples = samples;
      heard.bytes += audio.length;
      for (let i = 0; i + 2 < audio.length; i += 3) heard.loud = Math.max(heard.loud, Math.abs(audio.readIntBE(i, 3)) >> 8);
    });
    socket.bind(0, this.o.host, () => every(300, 0));
    this.songcast = tuner;
  }

  hangUp() {
    this.tuner?.destroy(); this.tuner = null;
    const sc = this.songcast;
    this.songcast = null;
    if (sc) { clearInterval(sc.timer); try { sc.leave(); } catch {} setTimeout(() => sc.socket.close(), 50); }
  }

  #skip(step) {
    const i = this.tracks.findIndex((t) => t.id === this.s.id) + step;
    if (this.tracks[i]) this.#play({ id: this.tracks[i].id });
  }

  #action(service, name, a) {
    const v = this.vars()[service];
    const { s } = this;
    const fail = (code, text) => { throw Object.assign(new Error(text), { code }); };
    const list = (tag, ids, all) => `<${tag}>${all.filter((t) => ids.split(' ').includes(String(t.id))).map((t) => `<Entry><Id>${t.id}</Id><Uri>${xml.escape(t.uri)}</Uri><Metadata>${xml.escape(t.metadata)}</Metadata></Entry>`).join('')}</${tag}>`;
    const transport = {
      Play: () => this.#play(), Pause: () => { s.state = 'Paused'; }, Stop: () => { s.state = 'Stopped'; s.seconds = 0; },
      Next: () => this.#skip(1), Previous: () => this.#skip(-1), SkipNext: () => this.#skip(1), SkipPrevious: () => this.#skip(-1),
      SetRepeat: () => { s.repeat = (a.Value ?? a.Repeat) === '1'; }, SetShuffle: () => { s.shuffle = (a.Value ?? a.Shuffle) === '1'; },
      SeekSecondAbsolute: () => { if ('StreamId' in a && Number(a.StreamId) !== s.trackCount) fail(800, 'Invalid stream id'); s.seconds = Number(a.Value ?? a.SecondAbsolute); },
      TransportState: () => ({ [service === 'Transport' ? 'State' : 'Value']: v.TransportState }),
      Repeat: () => ({ [service === 'Transport' ? 'Repeat' : 'Value']: s.repeat }), Shuffle: () => ({ [service === 'Transport' ? 'Shuffle' : 'Value']: s.shuffle }),
    };
    const own = {
      Product: {
        Product: () => ({ Room: this.o.room, Name: this.o.model, Info: '', Url: '', ImageUri: this.o.image, ImageHiresUri: this.o.image }), Model: () => ({ Name: this.o.model }),
        SetStandby: () => { s.standby = a.Value === '1'; if (s.standby) { s.state = 'Stopped'; s.seconds = 0; s.trackCount++; this.hangUp(); } },
        SetSourceIndex: () => { s.source = Number(a.Value); s.state = 'Stopped'; s.trackCount++; this.hangUp(); },
      },
      Volume: {
        Characteristics: () => ({ VolumeMax: 100, VolumeUnity: 80, VolumeSteps: 1, VolumeMilliDbPerStep: 1024 }),
        SetVolume: () => { const n = Number(a.Value); if (n > 80) fail(811, 'Volume invalid'); s.volume = n; },
        VolumeInc: () => { s.volume = Math.min(80, s.volume + 1); }, VolumeDec: () => { s.volume = Math.max(0, s.volume - 1); }, SetMute: () => { s.mute = a.Value === '1'; },
      },
      Info: { Counters: () => v, Track: () => v, Details: () => v },
      Time: { Time: () => v },
      Transport: { ...transport, ModeInfo: () => v, StreamInfo: () => v },
      Playlist: {
        ...transport,
        IdArray: () => ({ Token: 1, Array: v.IdArray }),
        ReadList: () => ({ TrackList: list('TrackList', a.IdList, this.tracks) }),
        Read: () => { const t = this.tracks.find((x) => x.id === Number(a.Id)) || fail(800, 'Invalid id'); return { Uri: t.uri, Metadata: t.metadata }; },
        Insert: () => {
          const at = a.AfterId === '0' ? 0 : this.tracks.findIndex((t) => t.id === Number(a.AfterId)) + 1;
          if (a.AfterId !== '0' && !at) fail(800, 'Invalid id');
          const id = this.nextId++;
          this.tracks.splice(at, 0, { id, uri: a.Uri, metadata: a.Metadata, duration: 100 });
          return { NewId: id };
        },
        DeleteId: () => { this.tracks = this.tracks.filter((t) => t.id !== Number(a.Value)); },
        DeleteAll: () => { this.tracks = []; s.id = 0; s.state = 'Stopped'; },
        Move: () => {
          const t = this.tracks.splice(this.tracks.findIndex((x) => x.id === Number(a.Value)), 1)[0];
          this.tracks.splice(a.AfterId === '0' ? 0 : this.tracks.findIndex((x) => x.id === Number(a.AfterId)) + 1, 0, t);
        },
        SeekId: () => { if (!this.tracks.some((t) => t.id === Number(a.Value))) fail(800, 'Invalid id'); this.hangUp(); this.#play({ id: Number(a.Value), source: 0 }); },
      },
      Radio: {
        ...transport, IdArray: () => ({ Token: 1, Array: v.IdArray }),
        ReadList: () => ({ ChannelList: list('ChannelList', a.IdList, this.presets) }),
        Channel: () => s.channel ? { Uri: s.channel.uri, Metadata: s.channel.metadata } : { Uri: this.presets.find((p) => p.id === s.radioId)?.uri || '', Metadata: this.presets.find((p) => p.id === s.radioId)?.metadata || '' },
        SetChannel: () => { s.channel = a.Uri ? { uri: a.Uri, metadata: a.Metadata } : null; s.radioId = 0; },
        SetId: () => { s.radioId = Number(a.Value); s.channel = null; },
        Play: () => { this.#play({ source: 1 }); this.#listen(); },
        Stop: () => { s.state = 'Stopped'; this.hangUp(); },
      },
      Receiver: {
        ...transport, Sender: () => v,
        // 和真機一樣：設定非空的來源會切到 Songcast 音源
        SetSender: () => { s.senderUri = a.Uri; s.senderMetadata = a.Metadata; if (a.Uri && s.source !== 2) { s.source = 2; s.state = 'Stopped'; s.trackCount++; this.hangUp(); } },
        Play: () => { this.#play({ source: 2 }); this.#join(); },
        Stop: () => { s.state = 'Stopped'; this.hangUp(); },
      },
      Volkano: { SoftwareVersion: () => ({ aSoftwareVersion: this.o.firmware }) },
      Update: { GetSoftwareStatus: () => ({ SoftwareStatus: JSON.stringify({ status: 'on_latest' }) }) },
      Pins: {
        GetIdArray: () => v, ReadList: () => ({ List: JSON.stringify(this.pins.filter((p) => JSON.parse(a.Ids).includes(p.id))) }),
        InvokeIndex: () => { if (!this.pins[Number(a.Index)]) fail(802, 'Index out of range'); this.#play({ source: 0 }); },
      },
    }[service]?.[name];
    if (own) return own() || {};
    if (v && name in v) return { Value: v[name] };
    return fail(401, 'Invalid Action');
  }

  #http(req, res) {
    const reply = (status, body = '', headers = {}) => res.writeHead(status, { Connection: 'close', ...headers }).end(body);
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const [, udn, part, verb] = req.url.split('/');
      if (udn !== this.udn) return reply(404);
      if (part === 'Upnp') return reply(200, this.#description());
      const service = /(?:openhome\.org|linn\.co\.uk)-(\w+)-/.exec(part)?.[1];
      if (verb === 'event') return this.#event(req, service, reply);
      const call = xml.find(xml.parse(Buffer.concat(chunks).toString()), 'Body').children[0];
      const args = Object.fromEntries(call.children.map((c) => [c.name, c.text]));
      this.calls.push({ service, action: call.name, args });
      const wrap = (inner) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`;
      try {
        const out = this.#action(service, call.name, args);
        reply(200, wrap(`<u:${call.name}Response xmlns:u="x">${Object.entries(out).map(([k, x]) => `<${k}>${xml.escape(typeof x === 'boolean' ? Number(x) : x)}</${k}>`).join('')}</u:${call.name}Response>`));
        this.#changed();
      } catch (e) {
        reply(500, wrap(`<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError><errorCode>${e.code}</errorCode><errorDescription>${e.message}</errorDescription></UPnPError></detail></s:Fault>`));
      }
      return undefined;
    });
  }

  #description() {
    const services = Object.entries(this.services).map(([n, v]) => {
      const base = `/${this.udn}/av.openhome.org-${n}-${v}`;
      return `<service><serviceType>urn:av-openhome-org:service:${n}:${v}</serviceType><serviceId>urn:av-openhome-org:serviceId:${n}</serviceId><SCPDURL>/x</SCPDURL><controlURL>${base}/control</controlURL><eventSubURL>${base}/event</eventSubURL></service>`;
    }).join('') + (this.o.firmware ? ['Volkano', 'Update'].map((n) => `<service><serviceType>urn:linn-co-uk:service:${n}:1</serviceType><serviceId>urn:linn-co-uk:serviceId:${n}</serviceId><SCPDURL>/x</SCPDURL><controlURL>/${this.udn}/linn.co.uk-${n}-1/control</controlURL><eventSubURL>/${this.udn}/linn.co.uk-${n}-1/event</eventSubURL></service>`).join('') : '');
    return `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:linn-co-uk:device:Source:1</deviceType><friendlyName>Linn ${this.o.room}</friendlyName><manufacturer>${this.o.manufacturer}</manufacturer><modelName>${this.o.model}</modelName><UDN>uuid:${this.udn}</UDN><serviceList>${services}</serviceList></device></root>`;
  }

  // ---- GENA ---------------------------------------------------------------

  #event(req, service, reply) {
    const { sid, callback } = req.headers;
    if (req.method === 'UNSUBSCRIBE') { this.subs.delete(sid); return reply(200); }
    if (this.o.events === 'refuse') return reply(412);
    if (sid) return this.subs.has(sid) ? reply(200, '', { SID: sid, TIMEOUT: 'Second-300' }) : reply(412);
    const sub = { sid: `uuid:${crypto.randomUUID()}`, url: callback.slice(1, -1), service, seq: 0, last: {}, queue: Promise.resolve() };
    this.subs.set(sub.sid, sub);
    reply(200, '', { SID: sub.sid, TIMEOUT: 'Second-300' });
    return this.#notify(sub);
  }

  #changed() { for (const sub of this.subs.values()) this.#notify(sub); }

  #notify(sub) {
    if (this.o.events === 'silent') return;
    const diff = Object.entries(this.vars()[sub.service]).filter(([k, v]) => sub.last[k] !== v);
    if (!diff.length) return;
    Object.assign(sub.last, Object.fromEntries(diff));
    const body = `<?xml version="1.0"?><e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0">${diff.map(([k, v]) => `<e:property><${k}>${xml.escape(typeof v === 'boolean' ? Number(v) : v)}</${k}></e:property>`).join('')}</e:propertyset>`;
    const seq = sub.seq++;
    sub.queue = sub.queue.then(() => request(sub.url, {
      method: 'NOTIFY', headers: { NT: 'upnp:event', NTS: 'upnp:propchange', SID: sub.sid, SEQ: seq }, body,
    })).catch(() => {});
  }
}

module.exports = { MockDS, didl };
