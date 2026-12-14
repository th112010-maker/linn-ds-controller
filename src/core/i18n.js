'use strict';
// 介面語言。程式碼裡直接寫繁體中文，並以它作為索引查 src/locales/en.json；查不到就顯示中文。
const en = require('../locales/en.json');

const LANGUAGES = ['zh-Hant', 'en'];
let language = 'zh-Hant';

const setLanguage = (v) => { language = LANGUAGES.includes(v) ? v : 'zh-Hant'; };
const getLanguage = () => language;
/** 目前語言的字典；繁體中文是原文，不需要字典。 */
const strings = () => (language === 'en' ? en : {});

/** 設定值轉成實際語言；'system' 依作業系統的語言，中文用繁體中文，其餘用英文。 */
const resolveLanguage = (setting, systemLanguages = []) => (LANGUAGES.includes(setting) ? setting : /^zh\b/i.test(systemLanguages[0] || 'zh') ? 'zh-Hant' : 'en');

const show = (v) => (Array.isArray(v) ? v.join(t('、')) : v instanceof Error ? v.message : String(v));

/** 翻譯並填入 {0}、{1}…。英文有單複數之分時字典是 [單數, 複數]，依 {0} 決定。renderer/i18n.js 有相同的函式。 */
function t(text, ...args) {
  const found = strings()[text] ?? text;
  const template = Array.isArray(found) ? found[String(args[0]) === '1' ? 0 : 1] : found;
  return template.replace(/\{(\d)\}/g, (_, i) => show(args[i]));
}

// 訊息可能先存起來、之後才顯示，而使用者中途會切換語言，所以都在讀取的當下才翻譯。
/** 稍後才顯示的訊息；用 String() 取得目前語言的文字。 */
const msg = (text, ...args) => ({ toString: () => t(text, ...args) });
/** 讓錯誤的 message 隨語言改變。 */
const localize = (error, text, ...args) => Object.defineProperty(error, 'message', { get: () => t(text, ...args), configurable: true });
/** 可以直接顯示給使用者的錯誤。 */
function fail(text, ...args) {
  const error = new Error(text);
  Error.captureStackTrace(error, fail);
  return localize(error, text, ...args);
}

module.exports = { LANGUAGES, setLanguage, getLanguage, resolveLanguage, strings, t, msg, localize, fail };
