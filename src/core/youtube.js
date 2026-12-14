'use strict';
// YouTube 影片的網址解析、標題查詢，以及存在本機的合輯。影片一律由官方播放器播放，這裡不碰影音內容。
const crypto = require('node:crypto');
const { fail } = require('./i18n');

const VIDEO = /^[\w-]{11}$/;
const LIST = /^[\w-]{12,64}$/;
const LIMITS = { albums: 200, items: 500, name: 80, text: 200 };

/** 從網址取出影片或播放清單的編號；看不懂就回傳 null。清單裡的單一影片網址視為那一部影片。 */
function parseYouTube(text) {
  const s = String(text).trim();
  if (VIDEO.test(s)) return { video: s };
  let url;
  try { url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const path = url.pathname.split('/').filter(Boolean);
  let video = '';
  if (host === 'youtu.be') [video = ''] = path;
  else if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  else if (['shorts', 'live', 'embed', 'v'].includes(path[0])) video = path[1] || '';
  else video = url.searchParams.get('v') || '';
  if (VIDEO.test(video)) return { video };
  const list = url.searchParams.get('list') || '';
  return LIST.test(list) ? { list } : null;
}

/** 一次貼上多個網址時逐一解析。 */
function parseMany(text) {
  const found = String(text).split(/[\s,，、]+/).filter(Boolean).map((x) => {
    const r = parseYouTube(x);
    if (!r) throw fail('「{0}」不是 YouTube 影片或播放清單的網址', x.slice(0, 80));
    return r;
  });
  if (!found.length) throw fail('請貼上 YouTube 影片或播放清單的網址');
  return found;
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 用 YouTube 公開的 oEmbed 查詢標題，不需要登入。 */
async function lookup(target, { fetch: get = fetch } = {}) {
  const page = target.video ? `https://www.youtube.com/watch?v=${target.video}` : `https://www.youtube.com/playlist?list=${target.list}`;
  let res;
  try {
    res = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`, { signal: AbortSignal.timeout(10000) });
  } catch {
    throw fail('連不到 YouTube，請檢查網路');
  }
  if (res.status === 401 || res.status === 403) throw fail(target.video ? '這部影片不允許在其他程式播放，或是私人影片' : '這個播放清單是私人的，請改成公開或不公開');
  if (res.status === 400 || res.status === 404) throw fail(target.video ? '找不到這部影片' : '找不到這個播放清單，或者它是私人的');
  if (!res.ok) throw fail('YouTube 暫時無法回應，請稍後再試');
  const d = await res.json().catch(() => ({}));
  return { id: target.video || target.list, title: clean(d.title, LIMITS.text), author: clean(d.author_name, LIMITS.text).replace(/ - Topic$/, '') };
}

/** 播放清單展開後一次查詢多部影片；查不到的（已刪除、私人）略過。 */
async function lookupMany(ids, options) {
  const queue = [...new Set(ids)].filter((id) => VIDEO.test(id)).slice(0, LIMITS.items);
  const out = new Array(queue.length);
  let i = 0;
  let last;
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (i < queue.length) {
      const n = i++;
      try { out[n] = await lookup({ video: queue[n] }, options); } catch (e) { last = e; }
    }
  }));
  const items = out.filter(Boolean);
  if (!items.length) throw last || fail('這個播放清單沒有可以播放的影片');
  return { items, skipped: queue.length - items.length };
}

function normalizeAlbums(list) {
  if (!Array.isArray(list)) throw fail('合輯資料不正確');
  if (list.length > LIMITS.albums) throw fail('最多只能建立 {0} 個合輯', LIMITS.albums);
  return list.map((a) => {
    const name = clean(a?.name, LIMITS.name);
    if (!name) throw fail('請輸入合輯名稱');
    const seen = new Set();
    const items = (Array.isArray(a.items) ? a.items : []).filter((x) => VIDEO.test(x?.id) && !seen.has(x.id) && seen.add(x.id));
    if (items.length > LIMITS.items) throw fail('一個合輯最多 {0} 部影片', LIMITS.items);
    return {
      id: /^[\w-]{1,40}$/.test(a.id) ? a.id : crypto.randomUUID(), name,
      items: items.map((x) => ({ id: x.id, title: clean(x.title, LIMITS.text), author: clean(x.author, LIMITS.text) })),
    };
  });
}

module.exports = { parseYouTube, parseMany, lookup, lookupMany, normalizeAlbums };
