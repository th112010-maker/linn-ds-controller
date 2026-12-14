// 介面語言。在 <head> 以 blocking="render" 載入，畫面第一次出現前文字就已經換好。
export const { language, strings } = window.linn.i18n;
const root = document.documentElement;

/** 翻譯並填入 {0}、{1}…；與 core/i18n.js 的 t 相同。 */
export function t(text, ...args) {
  const found = strings[text] ?? text;
  const template = Array.isArray(found) ? found[String(args[0]) === '1' ? 0 : 1] : found;
  return template.replace(/\{(\d)\}/g, (_, i) => String(args[i]));
}

/** 例如「12/21（週一）」「Mon, 21 Dec」。 */
export const dateText = (d, withYear = false) => d.toLocaleDateString(language === 'en' ? 'en-GB' : 'zh-TW', {
  ...(withYear ? { year: 'numeric' } : {}), month: language === 'en' ? 'short' : 'numeric', day: 'numeric', weekday: 'short',
});

// index.html 寫的是中文，其他語言時逐一換掉。標了 translate="no" 的（語言名稱）維持原文。
if (language !== 'zh-Hant') {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => (n.nodeType === Node.ELEMENT_NODE && (n.translate === false || n.matches('script, svg')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      const text = n.data.trim();
      if (text in strings) n.data = n.data.replace(text, () => t(text));
    } else {
      for (const name of ['title', 'aria-label', 'placeholder']) if (n.getAttribute(name) in strings) n.setAttribute(name, t(n.getAttribute(name)));
    }
  }
}
root.lang = language === 'en' ? 'en-GB' : language; // 英國格式：日期先寫日，時間用 24 小時制
