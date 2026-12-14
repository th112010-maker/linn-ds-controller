'use strict';
// 輕量 XML 解析器：只處理 UPnP 會用到的部分，不解析 DTD / 外部實體。

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] !== '#') return NAMED[code.toLowerCase()] ?? all;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

function escape(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>|[^<]+/g;
const ATTR = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const local = (name) => name.slice(name.indexOf(':') + 1);

/** 解析成 { name, attrs, children, text, start, end };name 不含命名空間前綴。 */
function parse(xml) {
  const src = String(xml ?? '');
  const doc = { name: '#document', attrs: {}, children: [], text: '', start: 0, end: src.length };
  const stack = [doc];
  for (const m of src.matchAll(TOKEN)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[2] !== undefined) {
      const name = local(m[2]);
      let i = stack.length - 1;
      while (i > 0 && stack[i].name !== name) i--;
      if (i > 0) {
        for (const node of stack.splice(i)) node.end = m.index + m[0].length;
      }
    } else if (m[3] !== undefined) {
      const attrs = {};
      for (const a of m[4].matchAll(ATTR)) attrs[local(a[1])] = decode(a[2] ?? a[3] ?? '');
      const node = { name: local(m[3]), attrs, children: [], text: '', start: m.index, end: m.index + m[0].length };
      top.children.push(node);
      if (!m[4].trimEnd().endsWith('/')) {
        node.openEnd = node.end;
        stack.push(node);
      }
    } else if (m[0][0] !== '<') {
      top.text += decode(m[0]);
    }
  }
  return doc;
}

const child = (node, name) => node?.children.find((c) => c.name === name);
const childText = (node, name) => (child(node, name)?.text ?? '').trim();

function findAll(node, name, out = []) {
  for (const c of node?.children ?? []) {
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}
const find = (node, name) => findAll(node, name)[0];

module.exports = { parse, escape, decode, child, childText, find, findAll };
