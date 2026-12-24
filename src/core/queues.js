'use strict';
// 使用者儲存的播放佇列。每個佇列一個檔案，因為曲目的中繼資料不小，不適合放進經常改寫的設定檔。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fail } = require('./i18n');

const LIMITS = { queues: 100, name: 80 };

function cleanName(name) {
  const text = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name);
  if (!text) throw fail('請輸入佇列名稱');
  return text;
}

/** 讀取一個檔案；內容不正確就丟出錯誤。 */
function read(file) {
  const { name, saved, tracks } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    name: cleanName(name), saved: Number(saved) || 0,
    tracks: tracks.filter((x) => x && typeof x.uri === 'string' && x.uri).map((x) => ({ uri: x.uri, metadata: String(x.metadata || '') })),
  };
}

class SavedQueues {
  /** @param dir 存放的資料夾；第一次儲存時才建立 */
  constructor(dir) { this.dir = dir; }

  #file(id) { return path.join(this.dir, `${id}.json`); }

  /** { id → { name, saved, count } }；曲目等到載入時才讀。損壞的檔案只略過，不刪除。 */
  get #index() {
    if (this.index) return this.index;
    this.index = new Map();
    let files = [];
    try { files = fs.readdirSync(this.dir); } catch {}
    for (const f of files) {
      const id = /^([\w-]{1,40})\.json$/.exec(f)?.[1];
      if (!id) continue;
      try {
        const { name, saved, tracks } = read(this.#file(id));
        this.index.set(id, { name, saved, count: tracks.length });
      } catch {}
    }
    return this.index;
  }

  #entry(id) {
    const entry = this.#index.get(id);
    if (!entry) throw fail('找不到這個已儲存的佇列');
    return entry;
  }

  #write(id, { name, saved, tracks }) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(`${this.#file(id)}.tmp`, JSON.stringify({ name, saved, tracks }));
    fs.renameSync(`${this.#file(id)}.tmp`, this.#file(id));
    this.#index.set(id, { name, saved, count: tracks.length });
  }

  /** 最近儲存的在前面。 */
  list() { return [...this.#index].map(([id, x]) => ({ id, ...x })).sort((a, b) => b.saved - a.saved); }

  /** @param id 要取代的佇列；省略就新增 */
  save(name, tracks, id) {
    const text = cleanName(name);
    if (!tracks.length) throw fail('播放佇列是空的');
    if (id) this.#entry(id);
    else if (this.#index.size >= LIMITS.queues) throw fail('最多只能儲存 {0} 個佇列', LIMITS.queues);
    this.#write(id || crypto.randomUUID(), { name: text, saved: Date.now(), tracks });
    return { count: tracks.length };
  }

  tracks(id) {
    this.#entry(id);
    try { return read(this.#file(id)).tracks; } catch { throw fail('這個佇列的檔案讀不到或已經損壞'); }
  }

  rename(id, name) {
    const { saved } = this.#entry(id);
    this.#write(id, { name: cleanName(name), saved, tracks: this.tracks(id) });
  }

  remove(id) {
    this.#entry(id);
    fs.rmSync(this.#file(id), { force: true });
    this.#index.delete(id);
  }
}

module.exports = { SavedQueues };
