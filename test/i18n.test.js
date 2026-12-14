'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const en = require('../src/locales/en.json');
const i18n = require('../src/core/i18n');
const { UpnpError } = require('../src/core/upnp');

const SRC = path.join(__dirname, '../src');
const CJK = /[　-〿㐀-鿿＀-￯]/;

/** 找出所有會顯示的中文：程式裡的字串、交給 t() 等函式的索引，以及 index.html 的文字與屬性。 */
function collect() {
  const used = new Set();
  const loose = []; // 沒有經過字典、只會顯示中文的寫法
  for (const dir of ['core', 'main', 'renderer']) {
    for (const file of fs.readdirSync(path.join(SRC, dir)).filter((f) => f.endsWith('.js'))) {
      fs.readFileSync(path.join(SRC, dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').forEach((line, i) => {
        const code = line.replace(/(^|\s)\/\/ .*$/, '');
        if (/\blog\(/.test(code) && !/fail\(|msg\(/.test(code)) return; // 開發用的記錄不翻譯
        if (/lang: 'zh-Hant'/.test(code)) return; // 切換鈕固定用對方的語言
        for (const m of code.matchAll(/(?:\b(?:t|msg|fail)\(|localize\(\w+, )'([^']+)'/g)) used.add(m[1]);
        for (const m of code.matchAll(/'([^'\n]*)'/g)) if (CJK.test(m[1])) used.add(m[1]);
        for (const m of code.matchAll(/`([^`\n]*)`/g)) if (CJK.test(m[1])) loose.push(`${file}:${i + 1} ${m[1]}`);
      });
    }
  }
  const html = fs.readFileSync(path.join(SRC, 'renderer/index.html'), 'utf8').replace(/<(\w+)[^>]*translate="no"[^>]*>.*?<\/\1>/g, '');
  for (const m of html.matchAll(/>([^<>]+)</g)) if (CJK.test(m[1])) used.add(m[1].trim());
  for (const m of html.matchAll(/ (title|aria-label|placeholder)="([^"]+)"/g)) if (CJK.test(m[2])) used.add(m[2]);
  return { used, loose };
}

test('英文字典涵蓋所有介面文字，也沒有多餘的項目', () => {
  const { used, loose } = collect();
  assert.deepEqual(loose, [], '不要用樣板字串組中文，請改用 t()');
  assert.ok(used.size > 250, `只找到 ${used.size} 個，擷取方式可能壞了`);
  assert.deepEqual([...used].filter((k) => !(k in en)), [], '缺少翻譯');
  assert.deepEqual(Object.keys(en).filter((k) => !used.has(k)), [], '已經沒有使用');
});

test('翻譯不含中文，填空的位置也一致', () => {
  const slots = (s) => [...new Set(s.match(/\{\d\}/g))].sort().join();
  for (const [key, value] of Object.entries(en)) {
    const forms = [value].flat();
    assert.ok(!Array.isArray(value) || forms.length === 2, key);
    for (const text of forms) {
      assert.ok(text && !CJK.test(text), `${key} → ${text}`);
      assert.ok(slots(text) === slots(key) || (forms.length === 2 && text === forms[0]), `${key} → ${text}`);
    }
  }
});

test('訊息在顯示的當下才翻譯，並處理單複數與巢狀內容', (t) => {
  t.after(() => i18n.setLanguage('zh-Hant'));
  const error = i18n.fail('找不到電台「{0}」', 'BBC {1}');
  const nested = i18n.msg('無法開始播放：{0}', error);
  const upnp = new UpnpError(701, '', 'Play');
  assert.equal(String(nested), '無法開始播放：找不到電台「BBC {1}」', '內容裡的大括號不會被當成填空');
  assert.equal(upnp.message, 'Play 失敗：UPnP 錯誤（代碼 701）');
  i18n.setLanguage('en');
  assert.equal(String(nested), 'Couldn’t start playback: Radio station “BBC {1}” not found');
  assert.equal(upnp.message, 'Play failed: UPnP error (code 701)');
  assert.ok(upnp instanceof Error && upnp.upnpCode === 701);
  assert.deepEqual([i18n.t('{0} 首', 1), i18n.t('{0} 首', 12), i18n.t('{0} 首', '1,200')], ['1 track', '12 tracks', '1,200 tracks']);
  assert.equal(i18n.t('沒有翻譯的字'), '沒有翻譯的字');
});

test('語言設定：自行選擇優先，否則跟隨系統', () => {
  const r = i18n.resolveLanguage;
  assert.deepEqual([r('en', ['zh-TW']), r('zh-Hant', ['en-US']), r('system', ['zh-TW', 'en-US']), r('system', ['zh-Hant-HK']), r('system', ['en-US']), r('system', ['ja-JP']), r('system', [])],
    ['en', 'zh-Hant', 'zh-Hant', 'zh-Hant', 'en', 'en', 'zh-Hant']);
});

