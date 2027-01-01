'use strict';
// 模擬 UPnP 音樂伺服器(ContentDirectory)。
const http = require('node:http');
const xml = require('../../src/core/xml');

const ROOT = '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">';
const folder = (id, title) => `<container id="${id}" parentID="0" childCount="3"><dc:title>${title}</dc:title><upnp:class>object.container.album.musicAlbum</upnp:class></container>`;

// 如同 Synology 的分類結構：根目錄 › 音樂 › 依各種方式分類。資料夾不附封面，封面在曲目上。
const ALBUMS = [
  ['夜曲全集', '蕭邦', '古典'], ['哥德堡變奏曲', '巴哈', '古典'], ['無伴奏大提琴組曲', '巴哈', '古典'], ['月光奏鳴曲', '貝多芬', '古典'], ['四季', '韋瓦第', '古典'],
  ['兒童情景', '舒曼', '古典'], ['貝加馬斯克組曲', '德布西', '印象派'], ['吉諾佩第', '薩提', '印象派'], ['水上音樂', '韓德爾', '巴洛克'], ['冬之旅', '舒伯特', '古典'], ['匈牙利舞曲', '布拉姆斯', '浪漫派'], ['抒情小品', '葛利格', '浪漫派'],
];
const COLORS = ['#23395d', '#6b2d2d', '#2d5a4a', '#5a4a1f', '#4a2d5a', '#1f4f5a', '#5a2d45', '#3a3f47', '#2f4a2d', '#63431f', '#2d355a', '#54303a'];

function catalogNodes(base) {
  const container = (id, title, cls) => `<container id="${id}" parentID="0"><dc:title>${title}</dc:title><upnp:class>object.container${cls}</upnp:class></container>`;
  const track = (a, n) => `<item id="s${a}-${n}" parentID="al${a}"><dc:title>${ALBUMS[a][0]} 第 ${n} 首</dc:title><upnp:artist>${ALBUMS[a][1]}</upnp:artist><upnp:album>${ALBUMS[a][0]}</upnp:album><upnp:albumArtURI>${base}/art/${a}.svg</upnp:albumArtURI><upnp:class>object.item.audioItem.musicTrack</upnp:class><res protocolInfo="http-get:*:audio/flac:*" duration="0:0${3 + (n % 4)}:1${n % 10}.000">${base}/t/${a}-${n}.flac</res></item>`;
  const songs = ALBUMS.map((_, a) => Array.from({ length: 4 + (a % 5) }, (__, n) => track(a, n + 1)));
  const album = (a) => container(`al${a}`, ALBUMS[a][0], '.album.musicAlbum');
  const groups = (column) => [...new Set(ALBUMS.map((x) => x[column]))];
  const of = (column, name) => ALBUMS.flatMap((x, a) => (x[column] === name ? [a] : []));
  return {
    0: [container('music', '音樂', ''), container('photo', '照片', '')],
    photo: [container('pal', '依專輯分類', '')],
    byfolder: [container('classic', '古典 › 精選（名稱很長的資料夾，用來確認畫面會截短而不是撐開版面）', ''), container('many', '收藏', ''), track(0, 1)],
    classic: [album(0), album(1)], many: [...Array.from({ length: 130 }, (_, i) => container(`m${i}`, `收藏 ${i + 1}`, '')), track(2, 1), track(2, 2)],
    ...Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`m${i}`, [track(i % 12, 1)]])),
    music: [container('byfolder', '依資料夾', ''), container('all', '所有音樂', ''), container('lists', '播放清單', ''), container('albums', '依專輯分類', ''), container('byartist', '依演出者分類', ''), container('genres', '依類型分類', ''), container('artists', '演出者/專輯', '')],
    all: songs.flat(), lists: [], albums: ALBUMS.map((_, a) => album(a)),
    artists: groups(1).map((g, i) => container(`ar${i}`, g, '.person.musicArtist')), genres: groups(2).map((g, i) => container(`ge${i}`, g, '.genre.musicGenre')),
    ...Object.fromEntries(songs.map((list, a) => [`al${a}`, list])),
    ...Object.fromEntries(groups(1).map((g, i) => [`ar${i}`, of(1, g).map(album)])),
    ...Object.fromEntries(groups(2).map((g, i) => [`ge${i}`, of(2, g).flatMap((a) => songs[a])])),
  };
}
const picture = (n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${COLORS[n % 12]}"/><stop offset="1" stop-color="#0d1017"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="${90 + ((n * 37) % 130)}" cy="${90 + ((n * 23) % 60)}" r="${36 + (n % 4) * 9}" fill="#e9e6df" opacity=".85"/><path d="M0 ${200 + (n % 5) * 8} Q150 ${160 + (n % 3) * 20} 300 ${205 - (n % 4) * 9} V300 H0z" fill="#0a0d13" opacity=".8"/></svg>`;

class MockServer {
  /**
   * @param o.search 'full'、'limited'（不支援 upnp:artist）、'broken'（宣稱支援卻失敗）或 'none'（如同 Synology）
   * @param o.catalog 提供演出者、專輯等分類與封面，如同實際的 NAS
   * @param o.allMusic 根目錄是否有「所有音樂」資料夾
   * @param o.audio (路徑) => { type, data } 曲目的音檔；沒有提供的回答 404。省略則不提供音檔
   */
  constructor({ host = '127.0.0.1', name = '測試音樂庫', search = 'full', allMusic = false, catalog = false, audio } = {}) {
    Object.assign(this, { host, name, search, allMusic, catalog, audio, calls: [], updateId: 1 });
    this.server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c)).on('end', () => {
        const art = /^\/art\/(\d+)\.svg$/.exec(req.url);
        if (art) { res.setHeader('Content-Type', 'image/svg+xml'); return res.end(picture(Number(art[1]))); }
        if (this.audio && req.url.startsWith('/t/')) return this.#sendAudio(req, res);
        if (req.method === 'GET') return res.end(this.#description());
        const call = xml.find(xml.parse(Buffer.concat(chunks).toString()), 'Body').children[0];
        const a = Object.fromEntries(call.children.map((c) => [c.name, c.text]));
        this.calls.push({ action: call.name, args: a });
        const answer = (inner) => res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${inner}</s:Body></s:Envelope>`);
        const fault = (code, text) => { res.statusCode = 500; answer(`<s:Fault><detail><UPnPError><errorCode>${code}</errorCode><errorDescription>${text}</errorDescription></UPnPError></detail></s:Fault>`); };
        if (call.name === 'GetSearchCapabilities') {
          const caps = { none: '', limited: 'dc:title,upnp:class,dc:creator,upnp:album' }[this.search] ?? 'dc:title,upnp:class,upnp:artist,upnp:album';
          return answer(`<u:GetSearchCapabilitiesResponse xmlns:u="x"><SearchCaps>${caps}</SearchCaps></u:GetSearchCapabilitiesResponse>`);
        }
        if (call.name === 'GetSystemUpdateID') return answer(`<u:GetSystemUpdateIDResponse xmlns:u="x"><Id>${this.updateId}</Id></u:GetSystemUpdateIDResponse>`);
        if (call.name === 'Search' && (this.search === 'none' || this.search === 'broken')) return fault(501, 'Action Failed');
        if (call.name === 'Search' && this.search === 'limited' && a.SearchCriteria.includes('upnp:artist')) return fault(708, 'Unsupported search criteria');
        const tracks = Array.from({ length: 120 }, (_, i) => this.#track(i + 1));
        let items = { 0: [folder('a1', '夜曲 &amp; 爵士'), folder('empty', '空資料夾'), ...(this.allMusic ? [folder('big', '所有音樂')] : [])], a1: tracks.slice(0, 3), big: tracks }[a.ObjectID] || [];
        if (call.name === 'Search') items = a.SearchCriteria.includes('曲目 2') ? [tracks[1]] : [];
        if (this.catalog && call.name === 'Browse') items = catalogNodes(`http://${this.host}:${this.port}`)[a.ObjectID] || [];
        const page = items.slice(Number(a.StartingIndex), Number(a.StartingIndex) + (Number(a.RequestedCount) || items.length));
        return res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${call.name}Response xmlns:u="x"><Result>${xml.escape(`${ROOT}${page.join('')}</DIDL-Lite>`)}</Result><NumberReturned>${page.length}</NumberReturned><TotalMatches>${items.length}</TotalMatches><UpdateID>1</UpdateID></u:${call.name}Response></s:Body></s:Envelope>`);
      });
    });
  }

  #sendAudio(req, res) {
    const file = this.audio(req.url);
    if (!file) { res.statusCode = 404; return res.end(); }
    const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '') || [];
    const end = to ? Number(to) + 1 : file.data.length;
    res.writeHead(from ? 206 : 200, {
      'Content-Type': file.type, 'Accept-Ranges': 'bytes', ...(from && { 'Content-Range': `bytes ${from}-${end - 1}/${file.data.length}` }),
    });
    return res.end(req.method === 'HEAD' ? undefined : file.data.subarray(Number(from || 0), end));
  }

  #track(n) {
    return `<item id="t${n}" parentID="a1"><dc:title>曲目 ${n}</dc:title><upnp:artist role="Composer">作曲家</upnp:artist><upnp:artist role="Performer">演奏者</upnp:artist><upnp:album>夜曲</upnp:album><upnp:class>object.item.audioItem.musicTrack</upnp:class>`
      + `<res protocolInfo="http-get:*:audio/flac:*" duration="0:03:0${n % 10}.000">http://10.9.9.9/t/${n}.flac</res><res protocolInfo="http-get:*:audio/flac:*">http://${this.host}:${this.port}/t/${n}.flac</res></item>`;
  }

  #description() {
    return `<root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><friendlyName>${this.name}</friendlyName><manufacturer>Test</manufacturer><modelName>Mock</modelName><UDN>uuid:mock-server-1</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><serviceId>cd</serviceId><controlURL>/control</controlURL><eventSubURL>/event</eventSubURL></service></serviceList></device></root>`;
  }

  get location() { return `http://${this.host}:${this.port}/desc.xml`; }
  async start(port = 0) { await new Promise((r) => this.server.listen(port, this.host, r)); this.port = this.server.address().port; return this; }
  stop() { this.server.closeAllConnections(); return new Promise((r) => this.server.close(r)); }
}

module.exports = { MockServer };
