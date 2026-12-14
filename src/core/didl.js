'use strict';
const xml = require('./xml');

const httpUrl = (u) => (/^https?:\/\//i.test(u || '') ? u.trim() : '');

function parseDuration(text) {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})/.exec(text || '');
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

/** 選出 DS 能直接播放的 http 資源；伺服器有多張網卡時優先用與伺服器相同的位址。 */
function pickResource(node, preferHost) {
  const list = node.children.filter((c) => c.name === 'res' && httpUrl(c.text.trim()));
  const audio = list.filter((r) => /^http-get:[^:]*:(audio\/|application\/ogg|\*)/i.test(r.attrs.protocolInfo || ''));
  const pool = audio.length ? audio : list;
  const same = preferHost && pool.find((r) => {
    try { return new URL(r.text.trim()).hostname === preferHost; } catch { return false; }
  });
  return same || pool[0];
}

function toItem(node, src, rootOpen, preferHost) {
  const all = (name) => node.children.filter((c) => c.name === name).map((c) => c.text.trim()).filter(Boolean);
  const artists = node.children.filter((c) => c.name === 'artist' && c.text.trim());
  const performer = artists.find((a) => /^(performer|artist)$/i.test(a.attrs.role || '')) || artists[0];
  const res = pickResource(node, preferHost);
  const cls = all('class')[0] || '';
  return {
    id: node.attrs.id || '',
    parentId: node.attrs.parentID || '',
    isContainer: node.name === 'container',
    childCount: node.attrs.childCount === undefined ? null : Number(node.attrs.childCount),
    class: cls,
    title: all('title')[0] || '',
    artist: performer?.text.trim() || all('creator')[0] || '',
    album: all('album')[0] || '',
    art: httpUrl(all('albumArtURI')[0]),
    trackNumber: Number(all('originalTrackNumber')[0]) || 0,
    uri: res ? res.text.trim() : '',
    duration: parseDuration(res?.attrs.duration || node.children.find((c) => c.name === 'res' && c.attrs.duration)?.attrs.duration),
    playable: node.name === 'item' && Boolean(res) && !/videoItem|imageItem/i.test(cls),
    metadata: node.name === 'item' && rootOpen ? `${rootOpen}${src.slice(node.start, node.end)}</DIDL-Lite>` : '',
  };
}

function parseDidl(src, { preferHost } = {}) {
  const root = xml.find(xml.parse(src), 'DIDL-Lite');
  if (!root) return [];
  // 保留原始根標籤（含命名空間宣告）,這樣單曲中繼資料可以原封不動交給 DS。
  const open = src.slice(root.start, root.openEnd ?? root.end);
  const rootOpen = /^<DIDL-Lite[\s>]/.test(open) ? open : '';
  return root.children
    .filter((c) => c.name === 'item' || c.name === 'container')
    .map((c) => toItem(c, src, rootOpen, preferHost));
}

const EMPTY = { title: '', artist: '', album: '', art: '', uri: '', duration: 0 };
function trackInfo(metadata, uri = '') {
  const item = parseDidl(metadata || '')[0];
  if (!item) return { ...EMPTY, uri };
  const { title, artist, album, art, duration } = item;
  return { title, artist, album, art, duration, uri: uri || item.uri };
}

module.exports = { parseDidl, trackInfo, parseDuration };
