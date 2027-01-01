'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { expandRanges } = require('./ranges');
const { normalizeSchedule, normalizeSkip } = require('./schedule');
const { normalizeAlbums } = require('./youtube');
const { LANGUAGES, fail } = require('./i18n');

const DEFAULTS = {
  scanRanges: [], // 其他網段要使用者自己填；本機網段會自動搜尋
  scanOnStart: true,
  linnPort: 55178,
  eventPort: 0,
  castPort: 55190, // 播放器從這個埠接收電腦的聲音（電台串流用 TCP、Songcast 用 UDP）；固定才方便設定防火牆
  castMode: 'songcast', // 電腦的聲音怎麼送到 LINN：songcast 延遲低、radio 當成網路電台（延遲 3–5 秒，相容性高）
  songcastLatency: 200, // Songcast 讓播放器先緩衝的毫秒數；越小越即時，但漏收的封包來不及補送時會斷音（實測 Majik DSM 跨網段：100 不穩、200 穩定）
  autoUpdate: true, // 每天向 GitHub 查詢有沒有新版本
  volumeCap: 100,
  linnOnly: true,
  theme: 'dark',
  language: 'en', // 新安裝以英文為主，繁體中文由使用者自己切換；system 跟隨作業系統、zh-Hant、en。已存過設定的舊版使用者保留原本的選擇
  clickAction: 'now', // 點選曲目時：now 立即播放、next 排下一首、end 加到最後
  folderView: 'grid', // 音樂庫「資料夾」的檢視：grid 縮圖、list 檔案管理員
  folderNames: 'short', // 檔案管理員的名稱：short 過長的截短成一行、full 換行顯示完整名稱
  treeWidth: 0, // 檔案管理員左側資料夾樹的寬度（像素）；0 表示依視窗大小自動決定
  sidePanel: 'open', // 右側的播放器與佇列：open 展開、closed 收成窄條，讓出寬度給音樂庫與 YouTube
  mediaKeys: true, // 視窗開著時，用鍵盤的媒體鍵控制播放器（其他程式同時就收不到這些鍵）
  selected: '',
  computerVolume: 50, // 用「這台電腦」播放時的音量
  known: [], // [{ udn, location, kind }]
  schedules: [],
  skipDates: [], // [{ from, to }] 不播放的日期
  scheduleRuns: {}, // { 排程 id: { started, ended } } 最近一次執行的日期
  positions: {}, // { 播放器 udn: { uri, seconds } } 佇列最後播放的位置，供排程接續
  keepAwake: true,
  castTo: 'linn', // YouTube 的聲音：linn 送到播放器、pc 留在電腦
  youtubeView: 'music', // YouTube 頁顯示的內容：music 音樂網站、video 影片網站、albums 自己的合輯
  albums: [], // YouTube 合輯 [{ id, name, items: [{ id, title, author }] }]
};

const port = (v, min) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > 65535) throw fail('連接埠「{0}」不正確', v);
  return n;
};

const CHECK = {
  scanRanges: (v) => { const list = v.map((x) => String(x).trim()).filter(Boolean); expandRanges(list); return list; },
  scanOnStart: Boolean,
  autoUpdate: Boolean,
  linnOnly: Boolean,
  linnPort: (v) => port(v, 1),
  eventPort: (v) => port(v, 0),
  castPort: (v) => port(v, 1),
  castMode: (v) => (v === 'radio' ? 'radio' : 'songcast'),
  songcastLatency: (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 40 || n > 1000) throw fail('Songcast 延遲需介於 40 到 1000 毫秒');
    return n;
  },
  volumeCap: (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw fail('音量上限需介於 1 到 100');
    return n;
  },
  theme: (v) => (['system', 'light', 'dark'].includes(v) ? v : 'dark'),
  language: (v) => (LANGUAGES.includes(v) || v === 'system' ? v : 'en'),
  clickAction: (v) => (['now', 'next', 'end'].includes(v) ? v : 'now'),
  folderView: (v) => (v === 'list' ? 'list' : 'grid'),
  folderNames: (v) => (v === 'full' ? 'full' : 'short'),
  treeWidth: (v) => { const n = Math.round(Number(v)); return n >= 160 && n <= 640 ? n : 0; },
  sidePanel: (v) => (v === 'closed' ? 'closed' : 'open'),
  mediaKeys: Boolean,
  selected: String,
  computerVolume: (v) => { const n = Math.round(Number(v)); return n >= 0 && n <= 100 ? n : 50; },
  schedules: (v) => v.map(normalizeSchedule),
  skipDates: normalizeSkip,
  scheduleRuns: (v) => ({ ...v }),
  positions: (v) => ({ ...v }),
  keepAwake: Boolean,
  castTo: (v) => (v === 'pc' ? 'pc' : 'linn'),
  youtubeView: (v) => (['video', 'albums'].includes(v) ? v : 'music'),
  albums: normalizeAlbums,
  known: (v) => v.filter((k) => k && typeof k.udn === 'string' && /^http:\/\//i.test(k.location)),
};

// 讀取設定檔時，清單中個別損壞的項目只略過該項。
const LOAD = {
  schedules: (v) => v.flatMap((s) => { try { return [normalizeSchedule(s)]; } catch { return []; } }),
  albums: (v) => v.flatMap((a) => { try { return normalizeAlbums([a]); } catch { return []; } }),
  skipDates: (v) => v.flatMap((r) => { try { return normalizeSkip([r]); } catch { return []; } }),
};

class Settings {
  /** @param file 設定檔路徑；省略則只存在記憶體（測試用） */
  constructor(file) {
    this.file = file;
    this.data = structuredClone(DEFAULTS);
    if (!file) return;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    for (const key of Object.keys(DEFAULTS)) {
      if (key in saved) try { this.data[key] = (LOAD[key] || CHECK[key])(saved[key]); } catch {}
    }
    // 2.0 的介面以深色為準；1.x 沒有改過外觀（預設跟隨系統）的設定一併換成深色。
    if (!('clickAction' in saved) && this.data.theme === 'system') this.data.theme = 'dark';
  }

  get(key) { return this.data[key]; }

  /** 全部驗證通過才會寫入。 */
  update(patch) {
    const next = {};
    for (const [key, value] of Object.entries(patch)) if (Object.hasOwn(CHECK, key)) next[key] = CHECK[key](value);
    Object.assign(this.data, next);
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2));
      fs.renameSync(`${this.file}.tmp`, this.file);
    }
    return this.public();
  }

  public() { const { known, schedules, skipDates, scheduleRuns, positions, albums, ...rest } = this.data; return rest; }
}

module.exports = { Settings, DEFAULTS };
