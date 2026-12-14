'use strict';
const { fail } = require('./i18n');

const MAX_HOSTS = 8192;

function ipToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}
const intToIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

/**
 * 解析單一網段，回傳 [first, last]（整數）。支援：
 *   192.168.99.0/24、192.168.99、192.168.99.*、192.168.99.10-50、
 *   192.168.99.10-192.168.99.50、192.168.99.48
 */
function parseRange(text) {
  const s = String(text).trim();
  const bad = (why) => { throw fail(why, s); };
  let m;
  if ((m = /^([\d.]+)\/(\d{1,2})$/.exec(s))) {
    const ip = ipToInt(m[1]);
    const bits = Number(m[2]);
    if (ip === null || bits > 32) bad('網段「{0}」格式不正確');
    const size = 2 ** (32 - bits);
    const base = Math.floor(ip / size) * size;
    return bits >= 31 ? [base, base + size - 1] : [base + 1, base + size - 2];
  }
  if ((m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})(?:\.\*|\.)?$/.exec(s))) {
    const base = ipToInt(`${m[1]}.0`);
    if (base === null) bad('網段「{0}」格式不正確');
    return [base + 1, base + 254];
  }
  if ((m = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(s))) {
    const a = ipToInt(m[1]);
    const b = m[2].includes('.') ? ipToInt(m[2]) : ipToInt(m[1].replace(/\d+$/, m[2]));
    if (a === null || b === null) bad('網段「{0}」格式不正確');
    if (b < a) bad('網段「{0}」的結尾小於開頭');
    return [a, b];
  }
  const ip = ipToInt(s);
  if (ip === null) bad('網段「{0}」格式不正確，請用 192.168.99.0/24 或 192.168.99.10-50');
  return [ip, ip];
}

/** 展開多個網段為不重複的 IP 清單。 */
function expandRanges(list) {
  const spans = list.map((x) => String(x).trim()).filter(Boolean).map(parseRange);
  const total = spans.reduce((n, [a, b]) => n + b - a + 1, 0);
  if (total > MAX_HOSTS) throw fail('掃描範圍共 {0} 個位址，超過上限 {1}，請縮小網段', total, MAX_HOSTS);
  const seen = new Set();
  for (const [a, b] of spans) for (let n = a; n <= b; n++) seen.add(n);
  return [...seen].map(intToIp);
}

module.exports = { parseRange, expandRanges, ipToInt, intToIp, MAX_HOSTS };
