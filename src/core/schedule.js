'use strict';
const { fail, t } = require('./i18n');
// 排程的資料格式與時間計算。全部以本機時間為準，不含任何計時器或網路動作。

const DAY = 24 * 60;
const WEEK = 7 * DAY;

const minutes = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
/** 結束時間早於開始時間代表隔天結束。 */
const duration = (s) => (minutes(s.end) - minutes(s.start) + DAY) % DAY;
const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function time(v, message) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw fail(message);
  return String(v);
}

function date(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  const d = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!d || dateKey(d) !== v) throw fail('日期不正確');
  return v;
}

/** 檢查並整理一筆排程；不正確就丟出可直接顯示的訊息。 */
function normalizeSchedule(s) {
  const days = [...new Set((s.days || []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  if (!days.length) throw fail('請至少選擇一天');
  if (!s.udn) throw fail('請選擇播放器');
  const start = time(s.start, '請填寫開始時間');
  const end = time(s.end, '請填寫結束時間');
  if (start === end) throw fail('開始和結束時間不能相同');
  let content;
  if (s.content?.type === 'radio') {
    const { id, uri, title } = s.content;
    if (!Number(id)) throw fail('請選擇電台');
    content = { type: 'radio', id: Number(id), uri: String(uri || ''), title: String(title || '') };
  } else {
    content = { type: 'playlist', from: s.content?.from === 'resume' ? 'resume' : 'first', repeat: s.content?.repeat !== false };
  }
  let volume = null;
  if (s.volume !== null && s.volume !== undefined && s.volume !== '') {
    volume = Number(s.volume);
    if (!Number.isInteger(volume) || volume < 0 || volume > 100) throw fail('音量需介於 0 到 100');
  }
  return {
    id: String(s.id), name: String(s.name || '').trim().slice(0, 60) || t('未命名排程'), udn: String(s.udn), room: String(s.room || ''),
    days, start, end, content, volume, endAction: s.endAction === 'standby' ? 'standby' : 'stop', enabled: s.enabled !== false,
  };
}

/** 不播放的日期區間，依日期排序。 */
function normalizeSkip(list) {
  return list.map(({ from, to }) => {
    const r = { from: date(from), to: date(to || from) };
    if (r.to < r.from) throw fail('結束日期不能早於開始日期');
    return r;
  }).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/** 兩個排程在一週當中是否有任何時段重疊；首尾相接不算。 */
function overlaps(a, b) {
  return a.days.some((x) => b.days.some((y) => {
    const gap = ((y * DAY + minutes(b.start)) - (x * DAY + minutes(a.start)) + WEEK) % WEEK;
    return gap < duration(a) || WEEK - gap < duration(b);
  }));
}

/** 某一天開始的那一次播放；當天不播就回傳 null。 */
function occurrenceOn(s, day, skip = []) {
  const key = dateKey(day);
  if (!s.days.includes(day.getDay()) || skip.some((r) => r.from <= key && key <= r.to)) return null;
  const at = (hhmm, plus) => {
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate() + plus, h, m).getTime();
  };
  return { key, start: at(s.start, 0), end: at(s.end, s.end <= s.start ? 1 : 0) };
}

const dayFrom = (now, offset) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset); };

/** 最近一次已經到開始時間的播放（可能已結束）。 */
function latestOccurrence(s, now, skip) {
  for (const offset of [0, -1]) {
    const o = occurrenceOn(s, dayFrom(now, offset), skip);
    if (o && o.start <= now) return o;
  }
  return null;
}

/** 接下來會開始的那一次。 */
function nextOccurrence(s, now, skip) {
  for (let offset = 0; offset <= 400; offset++) {
    const o = occurrenceOn(s, dayFrom(now, offset), skip);
    if (o && o.start > now) return o;
  }
  return null;
}

module.exports = { normalizeSchedule, normalizeSkip, overlaps, occurrenceOn, latestOccurrence, nextOccurrence };
