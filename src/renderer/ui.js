// 共用的介面工具，不含任何播放器狀態。
import { t } from './i18n.js';

export const $ = (id) => document.getElementById(id);

/** 建立元素；文字一律用 textContent，裝置傳來的內容不會被當成 HTML。 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'data') Object.assign(node.dataset, v);
    else if (k.startsWith('aria-') || k === 'role') node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
export const setIcon = (button, name) => {
  const use = button.querySelector('use');
  if (use.getAttribute('href') !== `#i-${name}`) use.setAttribute('href', `#i-${name}`);
};
export const iconButton = (name, label, onclick, data = {}) => el('button', { type: 'button', class: 'icon', title: label, 'aria-label': label, onclick, data }, icon(name));
export const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
export const setLabel = (node, text) => { if (node.title !== text) { node.title = text; node.setAttribute('aria-label', text); } };

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function syncRange(input, value, max) {
  if (max !== undefined) input.max = max;
  if (value !== undefined) input.value = value;
  input.style.setProperty('--attr-max', input.max);
  input.style.setProperty('--control-value', input.value);
}

/** actions：通知上的按鈕 [{ label, onclick }]。有按鈕的通知不會自己消失。 */
export function toast(text, bad = false, actions = []) {
  const box = $('toasts');
  const close = () => {
    const hadFocus = item.contains(document.activeElement);
    item.remove();
    if (!box.children.length) box.hidePopover();
    if (hadFocus) (box.querySelector('button') || $('open-settings')).focus();
  };
  const buttons = actions.map((a) => el('button', { type: 'button', onclick: () => { close(); a.onclick(); } }, a.label));
  const item = el('div', { class: bad ? 'toast bad' : 'toast' }, el('div', { class: 'toast-body' }, el('p', {}, text), buttons.length ? el('div', { class: 'toast-actions' }, ...buttons) : ''), iconButton('close', t('關閉通知'), close));
  while (box.children.length >= 3) box.firstChild.remove();
  box.append(item);
  if (!box.matches(':popover-open')) box.showPopover();
  if (document.ariaNotify) document.ariaNotify(text); else item.setAttribute('role', 'status');
  const expire = () => { if (item.matches(':hover, :focus-within')) setTimeout(expire, 2000); else if (item.isConnected) close(); };
  if (!actions.length) setTimeout(expire, bad ? 9000 : 5000);
}

export async function run(promise) {
  try { return await promise; } catch (e) { toast(e.message, true); return undefined; }
}

export function confirm(title, text, ok) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}

/** 以新的內容取代清單，並保留捲動位置與鍵盤焦點。 */
export function fillRows(container, rows) {
  const focused = container.contains(document.activeElement) ? document.activeElement : null;
  const key = focused && [focused.closest('[data-id]')?.dataset.id, focused.dataset.action];
  const top = container.scrollTop;
  container.replaceChildren(...rows);
  container.scrollTop = top;
  if (key) {
    const row = [...container.children].find((r) => r.dataset.id === key[0]);
    (row?.querySelector(`[data-action="${key[1]}"]`) || row?.querySelector('.main'))?.focus();
  }
}

/** 圖片載入成功才蓋掉後面的圖示；讀不到就維持圖示。 */
export function showImage(img, url) {
  if (img.dataset.url === url) return;
  img.dataset.url = url;
  img.hidden = true;
  if (!url) { img.removeAttribute('src'); return; }
  img.onload = () => { img.hidden = false; };
  img.onerror = () => { img.hidden = true; };
  img.src = url;
}

/** 帶有替代圖示的封面；art 可以稍後再用 setArt 補上。 */
export function picture(cls, art, fallback) {
  const box = el('span', { class: cls }, icon(fallback));
  setArt(box, art);
  return box;
}
export function setArt(box, art) {
  if (!art || box.querySelector('img')) return;
  const img = el('img', { alt: '', loading: 'lazy' });
  img.onload = () => box.replaceChildren(img);
  img.onerror = () => img.remove();
  img.src = art;
  box.append(img);
}

export function row({ id, number, title, detail, time, art, fallback = 'note', label, onclick, disabled = false, tools = [] }) {
  return el('li', { class: 'row', data: { id } },
    el('button', { type: 'button', class: 'main', title: label ? t('{0}：{1}', label, title) : title, onclick, disabled, data: { action: 'main' } },
      number === undefined ? null : el('span', { class: 'num' }, String(number)),
      picture('thumb', art, fallback),
      el('span', {}, el('b', {}, title || t('未命名')), detail ? el('i', {}, detail) : null),
      time ? el('time', {}, clock(time)) : null),
    tools.length ? el('div', { class: 'tools' }, ...tools) : null);
}

/** 封面卡片。play 是封面上的播放鍵，more 會開啟選單。 */
export function tile({ id, title, detail = '', art, fallback, label, onclick, disabled = false, play, more }) {
  const tools = [
    play ? iconButton('play', t('播放「{0}」', title), play, { action: 'play' }) : null,
    more ? iconButton('more', t('「{0}」的更多動作', title), (e) => openMenu(e.currentTarget, more()), { action: 'more' }) : null,
  ].filter(Boolean);
  return el('li', { class: 'tile', data: { id } },
    el('button', { type: 'button', class: 'main', title: label ? t('{0}：{1}', label, title) : title, onclick, disabled, data: { action: 'main' } },
      picture('cover', art, fallback), el('b', {}, title || t('未命名')), el('i', {}, detail)),
    tools.length ? el('div', { class: 'tile-tools' }, ...tools) : null);
}

// ---- 選單 -----------------------------------------------------------------

const menu = $('menu');
let menuSource = null;
let menuClosed = { source: null, at: 0 };

/**
 * 在按鈕旁開啟選單。全程式共用一個選單，因為同時只會開一個。
 * items：[{ text, detail, icon, onclick, disabled, checked }]；有 checked 的項目是單選。
 */
export function openMenu(source, items) {
  // 選單開著時再按一次同一個按鈕，按下的瞬間就已經關閉，不要又打開。
  if (menu.matches(':popover-open')) { menu.hidePopover(); if (menuSource === source) return; }
  if (menuClosed.source === source && performance.now() - menuClosed.at < 250) return;
  $('menu-items').setAttribute('aria-label', source.getAttribute('aria-label') || source.title || source.textContent.trim());
  $('menu-items').replaceChildren(...items.map((item) => {
    const radio = item.checked !== undefined;
    return el('button', {
      type: 'button', role: radio ? 'menuitemradio' : 'menuitem', tabIndex: -1, disabled: Boolean(item.disabled), ...(radio ? { 'aria-checked': String(item.checked) } : {}),
      onclick: () => { menu.hidePopover(); menuClosed.source = null; item.onclick(); },
    }, radio ? (item.checked ? icon('check') : el('span', { class: 'blank' })) : item.icon ? icon(item.icon) : null,
    el('span', {}, item.text, item.detail ? el('small', {}, item.detail) : null));
  }));
  menuSource = source;
  menu.showPopover({ source });
  source.setAttribute('aria-expanded', 'true');
  ($('menu-items').querySelector('[aria-checked="true"]:enabled') || $('menu-items').querySelector('button:enabled'))?.focus();
}
const menuItems = () => [...$('menu-items').querySelectorAll('button:enabled')];
menu.addEventListener('beforetoggle', (e) => {
  if (e.newState !== 'closed' || !menuSource) return;
  menuClosed = { source: menuSource, at: performance.now() };
  if (menuSource.hasAttribute('aria-haspopup')) menuSource.setAttribute('aria-expanded', 'false'); else menuSource.removeAttribute('aria-expanded');
  if (menu.contains(document.activeElement)) menuSource.focus();
  menuSource = null;
});
menu.addEventListener('keydown', (e) => {
  const list = menuItems();
  const i = list.indexOf(document.activeElement);
  const to = { ArrowDown: (i + 1) % list.length, ArrowUp: (i - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
  if (e.key === 'Tab') menu.hidePopover();
  if (to === undefined) return;
  e.preventDefault();
  e.stopPropagation();
  list[to]?.focus();
});
menu.addEventListener('pointermove', (e) => { const b = e.target.closest('button:enabled'); if (b && b !== document.activeElement) b.focus(); });

/** 分頁列：方向鍵切換，只有選取的分頁在 Tab 順序中。 */
export function fillTabs(box, panel, items, selected, pick) {
  const hadFocus = box.contains(document.activeElement);
  box.replaceChildren(...items.map(({ key, text }) => el('button', {
    type: 'button', role: 'tab', id: `${box.id}-${key}`, 'aria-selected': String(key === selected), 'aria-controls': panel.id, tabIndex: key === selected ? 0 : -1, onclick: () => pick(key), data: { key },
  }, text)));
  if (selected) panel.setAttribute('aria-labelledby', `${box.id}-${selected}`);
  const on = box.querySelector('[aria-selected="true"]');
  if (hadFocus) on?.focus();
  box.onkeydown = (e) => {
    const list = [...box.children];
    const i = list.indexOf(e.target);
    const to = { ArrowRight: (i + 1) % list.length, ArrowLeft: (i + list.length - 1) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (i < 0 || to === undefined) return;
    e.preventDefault();
    list[to].focus();
    pick(list[to].dataset.key);
  };
}
