'use strict';
const { soap } = require('./upnp');
const { parseDidl } = require('./didl');

const CDS = 'schemas-upnp-org/ContentDirectory';
const FOLDER_LIMIT = 500; // 一次加入的曲目上限
const SUBFOLDER_LIMIT = 60; // 一次最多讀幾個資料夾
const INDEX_TTL = 10 * 60 * 1000;
const INDEX_LIMITS = { tracks: 30000, folders: 3000, depth: 8 };

// 多數伺服器在前兩層就有一個包含全部曲目的資料夾，直接讀它最快。
const ALL_MUSIC = /^(所有|全部)(音樂|音乐|歌曲|曲目)$|^all (music|tracks|songs|titles)$/i;
const NOT_MUSIC = /照片|圖片|图片|影片|視頻|视频|photo|picture|image|video|movie/i;

// 各家伺服器對分類資料夾的命名；同一類依序找，先符合的優先。「演出者/專輯」展開後是專輯，比直接列出曲目好瀏覽。
const CATEGORIES = {
  artists: [/^(演出者|藝人|歌手|艺术家|艺人)\s*[/／]\s*(專輯|专辑)$/, /^(依|按)?(演出者|藝人|歌手|艺术家|艺人)(分類|分类)?$/, /^(by )?artists?$/i, /^album artists?$/i],
  albums: [/^(依|按)?(專輯|专辑)(分類|分类)?$/, /^(by |all )?albums?$/i],
  tracks: [ALL_MUSIC],
  genres: [/^(依|按)?(類型|流派|曲風|类型|风格)(分類|分类)?$/, /^(by )?genres?$/i],
  playlists: [/^(播放清單|播放列表)$/, /^playlists?$/i],
};
const MUSIC = /音樂|音乐|music|audio/i;
const CATEGORY_TTL = 10 * 60 * 1000;

const normalize = (text) => String(text).normalize('NFKC').toLowerCase();

class MediaServer {
  constructor(desc) { this.desc = desc; this.peeks = new Map(); }

  snapshot() {
    const { udn, friendlyName, modelName, manufacturer, iconUrl, host, location } = this.desc;
    return { udn, name: friendlyName, modelName, manufacturer, icon: iconUrl, host, location };
  }

  #call(action, args, options) { return soap(this.desc.services[CDS], action, args, options); }

  async browse(id = '0', start = 0, count = 100) {
    return this.#page(await this.#call('Browse', {
      ObjectID: id, BrowseFlag: 'BrowseDirectChildren', Filter: '*', StartingIndex: start, RequestedCount: count, SortCriteria: '',
    }, { timeout: 20000 }));
  }

  #page(out) {
    const items = parseDidl(out.Result || '', { preferHost: this.desc.host });
    return { items, returned: Number(out.NumberReturned) || items.length, total: Number(out.TotalMatches) || items.length };
  }

  /**
   * 收集資料夾內可播放的曲目，包含子資料夾（例如演出者底下的各張專輯）；同一個檔案只收一次。
   * 回傳中的 limited 表示內容太多，只讀取了一部分。
   */
  async tracksIn(id) {
    const tracks = new Map();
    const visited = new Set();
    let limited = false;
    const collect = async (folder, depth) => {
      if (limited || visited.has(folder)) return;
      if (depth < 0 || visited.size >= SUBFOLDER_LIMIT) { limited = true; return; }
      visited.add(folder);
      const folders = [];
      for (let start = 0; ;) {
        const page = await this.browse(folder, start, 200);
        for (const i of page.items) {
          if (i.isContainer) folders.push(i.id);
          else if (i.playable && !tracks.has(i.uri)) {
            if (tracks.size >= FOLDER_LIMIT) { limited = true; return; }
            tracks.set(i.uri, i);
          }
        }
        start += page.returned;
        if (!page.returned || start >= page.total) break;
      }
      for (const f of folders) await collect(f, depth - 1);
    };
    await collect(id, 3);
    return { tracks: [...tracks.values()], limited };
  }

  // ---- 分類 ---------------------------------------------------------------

  #cached(slot, load) {
    const old = slot.get();
    if (old && Date.now() - old.at < CATEGORY_TTL) return old.promise;
    const entry = { at: Date.now(), promise: load() };
    slot.set(entry);
    entry.promise.catch(() => { if (slot.get() === entry) slot.set(undefined); });
    return entry.promise;
  }

  /** 找出演出者、專輯等分類所在的資料夾；找不到的分類不回傳。 */
  categories() {
    return this.#cached({ get: () => this.categoryCache, set: (v) => { this.categoryCache = v; } }, async () => {
      const root = (await this.browse('0')).items.filter((i) => i.isContainer && !NOT_MUSIC.test(i.title));
      const music = root.filter((i) => MUSIC.test(i.title) && !ALL_MUSIC.test(i.title.trim()));
      const folders = [...root];
      for (const f of music.slice(0, 4)) folders.push(...(await this.browse(f.id)).items.filter((i) => i.isContainer));
      return Object.entries(CATEGORIES).flatMap(([key, patterns]) => {
        for (const p of patterns) {
          const hit = folders.find((f) => p.test(f.title.trim()));
          if (hit) return [{ key, id: hit.id }];
        }
        return [];
      });
    });
  }

  /** 資料夾的封面與內容數量。伺服器多半不提供資料夾封面，所以取裡面第一個有封面的曲目。 */
  peek(id) {
    return this.#cached({ get: () => this.peeks.get(id), set: (v) => { if (v) this.peeks.set(id, v); else this.peeks.delete(id); } }, async () => {
      const page = await this.browse(id, 0, 12);
      const folders = page.items.filter((i) => i.isContainer);
      let art = page.items.find((i) => i.art)?.art || '';
      for (const f of folders.slice(0, 3)) {
        if (art) break;
        art = (await this.browse(f.id, 0, 12)).items.find((i) => i.art)?.art || '';
      }
      const unit = !folders.length ? 'track' : folders.every((f) => /musicAlbum/i.test(f.class)) ? 'album' : 'item';
      return { art, total: page.total, unit };
    });
  }

  // ---- 搜尋 ---------------------------------------------------------------

  /**
   * 搜尋曲名、演出者與專輯。伺服器支援就交給它；不支援（例如 Synology）則讀取曲目清單自行比對。
   * 回傳中的 limited 表示曲目太多，只搜尋了一部分。
   */
  async search(text, start = 0, count = 100) {
    const fields = await this.#searchFields();
    if (fields) {
      try {
        return await this.#nativeSearch(fields, text, start, count);
      } catch (e) {
        // 有些伺服器宣稱支援卻無法執行；改用自行比對，連線問題則照常回報。
        if (e.name !== 'UpnpError') throw e;
        this.fields = null;
      }
    }
    return this.#localSearch(text, start, count);
  }

  /** 伺服器可用來搜尋的欄位；null 表示不支援搜尋。 */
  async #searchFields() {
    if (this.fields !== undefined) return this.fields;
    let caps = '';
    try {
      caps = (await this.#call('GetSearchCapabilities')).SearchCaps || '';
    } catch (e) {
      if (e.name !== 'UpnpError') throw e;
    }
    const list = caps.split(',').map((x) => x.trim());
    const has = (f) => list.includes('*') || list.includes(f);
    this.fields = has('dc:title') && has('upnp:class')
      ? ['dc:title', has('upnp:artist') ? 'upnp:artist' : 'dc:creator', 'upnp:album'].filter(has)
      : null;
    return this.fields;
  }

  async #nativeSearch(fields, text, start, count) {
    const term = String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return this.#page(await this.#call('Search', {
      ContainerID: '0',
      SearchCriteria: `upnp:class derivedfrom "object.item.audioItem" and (${fields.map((f) => `${f} contains "${term}"`).join(' or ')})`,
      Filter: '*', StartingIndex: start, RequestedCount: count, SortCriteria: '',
    }, { timeout: 20000 }));
  }

  async #localSearch(text, start, count) {
    const { tracks, limited } = await this.#index();
    const words = normalize(text).split(/\s+/).filter(Boolean);
    const matches = tracks.filter((t) => words.every((w) => t.text.includes(w)));
    const items = matches.slice(start, start + count).map((t) => t.item);
    return { items, returned: items.length, total: matches.length, limited };
  }

  /** 取得曲目清單。伺服器內容更新或超過時效才重新讀取；同時多次搜尋共用同一次讀取。 */
  async #index() {
    const version = await this.#call('GetSystemUpdateID').then((o) => o.Id ?? '', () => '');
    const fresh = this.index && this.index.version === version && Date.now() - this.index.at < INDEX_TTL;
    if (!fresh) {
      const index = { version, at: Date.now() };
      index.promise = this.#collect();
      this.index = index;
      index.promise.catch(() => { if (this.index === index) this.index = null; });
    }
    return this.index.promise;
  }

  async #collect() {
    const tracks = new Map();
    const visited = new Set(['0']);
    let limited = false;

    /** 讀完一個資料夾：曲目放進清單，回傳子資料夾。 */
    const readFolder = async (id) => {
      const folders = [];
      for (let start = 0; ;) {
        const page = await this.browse(id, start, 200);
        for (const item of page.items) {
          if (item.isContainer) folders.push(item);
          else if (item.playable && !tracks.has(item.uri)) {
            if (tracks.size >= INDEX_LIMITS.tracks) { limited = true; return []; }
            tracks.set(item.uri, { item, text: normalize(`${item.title}\n${item.artist}\n${item.album}`) });
          }
        }
        start += page.returned;
        if (!page.returned || start >= page.total) return folders;
      }
    };

    let level = (await readFolder('0')).filter((f) => !NOT_MUSIC.test(f.title));
    for (let depth = 1; level.length && !limited; depth++) {
      const all = level.find((f) => ALL_MUSIC.test(f.title.trim()));
      if (all) {
        await readFolder(all.id);
        if (tracks.size) break;
      }
      if (depth > INDEX_LIMITS.depth) { limited = true; break; }
      const next = [];
      const queue = level.filter((f) => !visited.has(f.id));
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (queue.length && !limited) {
          const { id } = queue.shift();
          if (visited.has(id)) continue;
          if (visited.size >= INDEX_LIMITS.folders) { limited = true; return; }
          visited.add(id);
          try {
            next.push(...await readFolder(id));
          } catch (e) {
            if (e.name !== 'UpnpError') throw e; // 個別資料夾讀不到就略過
          }
        }
      }));
      level = next;
    }
    return { tracks: [...tracks.values()], limited };
  }
}

module.exports = { MediaServer };
