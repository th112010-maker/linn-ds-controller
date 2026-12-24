// 音樂瀏覽：「正在播放」下方的橫向書架，與完整的「音樂庫」頁。
import { $, el, icon, iconButton, clock, setText, fillRows, fillTabs, run, toast, row, tile, picture, setArt, openMenu } from './ui.js';
import { resetTree, showTree } from './tree.js';
import { t } from './i18n.js';
import { api, state, lists, current, command } from './state.js';

const TABS = { artists: t('演出者'), albums: t('專輯'), tracks: t('曲目'), genres: t('類型'), playlists: t('播放清單'), folders: t('資料夾'), radio: t('電台'), pins: 'Pins' };
const ICONS = { artists: 'person', albums: 'disc', tracks: 'note', genres: 'note', playlists: 'queue', folders: 'folder' };
const sizeText = (p) => {
  const total = p.total.toLocaleString();
  return p.unit === 'track' ? t('{0} 首', total) : p.unit === 'album' ? t('{0} 張專輯', total) : t('{0} 個項目', total);
};
const CLICK_LABEL = { now: t('立即播放'), next: t('排在下一首'), end: t('加到佇列最後') };

// 兩處共用同一台伺服器與分類；各自記住選了哪個分頁。
const catalog = { server: '', chosen: false, ids: {}, ticket: 0 };
const shelf = { tab: '', items: [], next: 0, total: 0, ticket: 0 };
const library = { tab: '', path: [], items: [], next: 0, total: 0, query: '', ticket: 0 };
const levels = new Map(); // 離開的每一層：已讀取的項目與捲動位置，回上一層時直接還原
let showView = () => {};
export const onShowView = (fn) => { showView = fn; };

const isLocal = (tab) => tab === 'radio' || tab === 'pins'; // 來自播放器，不是音樂伺服器

// ---- 伺服器與分頁 ---------------------------------------------------------

/** 自動選擇伺服器：優先和播放器同網段，播放器才連得到音檔。使用者選過或已開始瀏覽就不再更動。 */
function pickServer() {
  const exists = state.servers.some((s) => s.udn === catalog.server);
  if (exists && (catalog.chosen || library.path.length > 1 || library.query)) return;
  const net = (ip) => (ip || '').split('.').slice(0, 3).join('.');
  const best = (state.servers.find((s) => net(s.host) === net(current()?.host)) || state.servers[0])?.udn || '';
  if (best !== catalog.server) useServer(best);
}

async function useServer(udn, chosen = false) {
  const ticket = ++catalog.ticket;
  Object.assign(catalog, { server: udn, chosen, ids: {}, loading: Boolean(udn) });
  peeks.clear();
  levels.clear();
  resetTree(udn);
  Object.assign(library, { path: [], items: [], query: '', ticket: library.ticket + 1 });
  $('server').value = udn;
  renderTabs();
  if (!udn) { pickTab(shelf); pickTab(library); return; }
  const found = await api.categories(udn).catch(() => []); // 讀不到分類時仍可用資料夾瀏覽，那裡會顯示原因
  if (ticket !== catalog.ticket) return;
  catalog.ids = { ...Object.fromEntries(found.map((c) => [c.key, c.id])), folders: '0' };
  catalog.loading = false;
  pickTab(shelf);
  pickTab(library);
}

const tabKeys = () => Object.keys(TABS).filter((k) => (isLocal(k) ? current()?.features[k] !== false : k in catalog.ids));

/** 沿用使用者選過的分頁；沒選過或已不存在時用第一個。 */
function pickTab(where) {
  const keys = tabKeys();
  const tab = keys.includes(where.picked) ? where.picked : keys[0] || '';
  if (where === shelf) openShelf(tab); else openTab(tab);
}

function renderTabs() {
  const items = tabKeys().map((key) => ({ key, text: TABS[key] }));
  fillTabs($('shelf-tabs'), $('shelf-panel'), items, shelf.tab, (key) => { shelf.picked = key; openShelf(key); });
  fillTabs($('library-tabs'), $('library-panel'), items, library.query ? '' : library.tab, (key) => { library.picked = key; openTab(key); });
  if (library.query) $('library-tabs').firstChild?.setAttribute('tabindex', '0');
}

export function renderServers() {
  $('server').replaceChildren(...state.servers.map((s) => el('option', { value: s.udn }, s.name)));
  $('server').hidden = !state.servers.length;
  $('library-form').hidden = $('shelf-form').hidden = !state.servers.length;
  if (!state.servers.some((s) => s.udn === catalog.server)) useServer('');
  pickServer();
  $('server').value = catalog.server;
}

/** 切換播放器後，電台與 Pins 可能不同，也可能更適合另一台伺服器。 */
export function playerChanged() {
  const before = catalog.server;
  if (state.servers.length) pickServer();
  if (catalog.server === before && !catalog.loading) { pickTab(shelf); if (isLocal(library.tab) || !library.tab) pickTab(library); }
}

/** 電台或 Pins 的內容更新了。 */
export function localListChanged() {
  if (isLocal(shelf.tab)) renderShelf();
  if (isLocal(library.tab) && !library.query) renderLibrary();
}

// ---- 卡片 -----------------------------------------------------------------

async function enqueue(item, mode) {
  const d = current();
  if (!d) { toast(t('請先選擇播放器'), true); return; }
  const r = await run(api.enqueue(d.udn, catalog.server, [item], mode));
  if (!r) return;
  const where = { now: t('正在「{0}」播放', d.room), next: t('已排在下一首'), end: t('已加到佇列最後') }[mode];
  toast(r.added < r.total ? t('佇列已滿，只加入了 {0} 首', r.added) : r.limited ? t('內容太多，只讀取了一部分，加入了 {0} 首', r.added) : r.total > 1 ? t('{1}，共 {0} 首', r.total, where) : where);
}

const enqueueMenu = (item) => [
  { text: t('立即播放'), icon: 'play', onclick: () => enqueue(item, 'now') },
  { text: t('排在下一首'), icon: 'playnext', onclick: () => enqueue(item, 'next') },
  { text: t('加到佇列最後'), icon: 'plus', onclick: () => enqueue(item, 'end') },
];

// 伺服器多半不提供資料夾封面，捲到看得見時才去讀裡面的曲目，一次最多三個。
const peeks = new Map();
const waiting = [];
let reading = 0;
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) { watcher.unobserve(target); waiting.push(target); }
  readNext();
}, { rootMargin: '150px' });

async function readNext() {
  while (reading < 3 && waiting.length) {
    const node = waiting.shift();
    if (!node.isConnected) continue;
    reading++;
    peek(node.dataset.id).then((p) => dress(node, p), () => {}).finally(() => { reading--; readNext(); });
  }
}
function peek(id) {
  if (!peeks.has(id)) {
    const job = api.peek(catalog.server, id);
    peeks.set(id, job);
    job.catch(() => peeks.delete(id));
  }
  return peeks.get(id);
}
function dress(node, p) {
  setArt(node.querySelector('.cover'), p.art);
  const detail = node.querySelector('i');
  if (!detail.textContent) setText(detail, sizeText(p));
}

/** 音樂伺服器項目的卡片。open 決定點選資料夾時去哪裡。 */
function itemTile(item, tab, open) {
  const usable = item.isContainer || item.playable;
  const action = state.settings.clickAction;
  const node = tile({
    id: item.id, title: item.title, detail: item.artist, art: item.art, fallback: item.isContainer ? (/musicAlbum/i.test(item.class) ? 'disc' : /person/i.test(item.class) ? 'person' : ICONS[tab] || 'folder') : 'note',
    label: item.isContainer ? t('開啟') : CLICK_LABEL[action], disabled: !usable, onclick: () => (item.isContainer ? open(item) : enqueue(item, state.settings.clickAction)),
    play: usable ? () => enqueue(item, 'now') : null, more: usable ? () => enqueueMenu(item) : null,
  });
  if (item.isContainer) watcher.observe(node);
  return node;
}

const localTiles = (tab) => (tab === 'radio'
  ? lists.radio.map((r) => tile({ id: r.id, title: r.title, detail: r.artist, art: r.art, fallback: 'radio', label: t('播放'), onclick: () => command('playRadio', r.id) }))
  : lists.pins.map((p) => tile({ id: p.id, title: p.title, detail: p.description || p.mode, art: p.art, fallback: 'pin', label: t('播放'), onclick: () => command('invokePin', p.index) })));

const EMPTY = {
  radio: t('這台播放器沒有電台預設。可以用 LINN App 或 TuneIn 帳號設定。'),
  pins: t('還沒有設定 Pins。在 LINN App 把喜歡的內容釘選後，就會出現在這裡。'),
  playlists: t('音樂伺服器上沒有播放清單。'),
};
const NO_SERVER = t('找不到音樂伺服器（例如 NAS 的媒體伺服器）。可以到「系統」用 IP 手動加入。');

export function markRadio() {
  const d = current();
  const id = d?.sources[d.sourceIndex]?.type === 'Radio' ? String(d.radio.currentId) : '';
  for (const [box, tab] of [[$('shelf'), shelf.tab], [$('library-grid'), library.query ? '' : library.tab]]) {
    for (const n of box.children) {
      const on = tab === 'radio' && n.dataset.id === id;
      n.classList.toggle('current', on);
      if (on) n.firstChild.setAttribute('aria-current', 'true'); else n.firstChild.removeAttribute('aria-current');
    }
  }
}

// ---- 書架 -----------------------------------------------------------------

function openShelf(tab) {
  Object.assign(shelf, { tab, items: [], next: 0, total: 0, error: '', loading: false, ticket: shelf.ticket + 1 });
  $('shelf').replaceChildren();
  $('shelf').scrollLeft = 0;
  renderTabs();
  if (tab && !isLocal(tab)) loadShelf(); else renderShelf();
}

async function loadShelf() {
  if (shelf.loading) return;
  const { ticket } = shelf;
  shelf.loading = true;
  renderShelfHint();
  try {
    const page = await api.browse(catalog.server, catalog.ids[shelf.tab], shelf.next);
    if (ticket !== shelf.ticket) return;
    shelf.items.push(...page.items);
    shelf.next += page.returned;
    shelf.total = page.returned ? page.total : shelf.next;
    $('shelf').append(...page.items.map((item) => itemTile(item, shelf.tab, openFromShelf)));
  } catch (e) {
    if (ticket !== shelf.ticket) return;
    shelf.error = t('讀取失敗：{0}', e.message);
    shelf.total = shelf.next;
  }
  shelf.loading = false;
  renderShelfHint();
}

function renderShelf() {
  if (isLocal(shelf.tab)) { fillRows($('shelf'), localTiles(shelf.tab)); markRadio(); }
  renderShelfHint();
}

function renderShelfHint() {
  let hint = '';
  if (!$('shelf').children.length) {
    if (shelf.error) hint = shelf.error;
    else if (shelf.loading || catalog.loading) hint = t('讀取中…');
    else hint = EMPTY[shelf.tab] || (catalog.server ? t('這個分類是空的。') : NO_SERVER);
  }
  $('shelf-hint').hidden = !hint;
  setText($('shelf-hint'), hint);
  syncArrows();
}

function openFromShelf(item) {
  library.tab = library.picked = shelf.tab;
  showView('library');
  $('library-panel').focus();
  openFolder([{ id: catalog.ids[shelf.tab], title: TABS[shelf.tab] }, item]);
}

function syncArrows() {
  const box = $('shelf');
  const left = $('shelf-left');
  const right = $('shelf-right');
  const end = box.scrollLeft + box.clientWidth >= box.scrollWidth - 2;
  const focused = document.activeElement;
  left.hidden = box.scrollLeft < 2;
  right.hidden = end;
  // 捲到底時按鈕會消失，把鍵盤焦點移到另一側。
  if (focused === left && left.hidden) right.focus();
  if (focused === right && right.hidden) left.focus();
  if (box.scrollLeft + box.clientWidth * 2 > box.scrollWidth && shelf.next < shelf.total) loadShelf();
}
function page(direction) {
  const box = $('shelf');
  const step = (box.firstChild?.offsetWidth || 150) + 20;
  box.scrollBy({ left: direction * Math.max(1, Math.floor(box.clientWidth / step) - 1) * step });
}
$('shelf-left').onclick = () => page(-1);
$('shelf-right').onclick = () => page(1);
$('shelf').addEventListener('scroll', syncArrows, { passive: true });
$('shelf').addEventListener('wheel', (e) => {
  // 一般滑鼠只有上下滾輪，讓它也能左右捲動書架。
  if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  $('shelf').scrollBy({ left: e.deltaY, behavior: 'instant' });
}, { passive: false });
new ResizeObserver(syncArrows).observe($('shelf'));

// ---- 音樂庫 ---------------------------------------------------------------

function openTab(tab) {
  levels.clear();
  library.path = []; // 重新點分頁就是重新整理
  library.tab = tab;
  if (tab && !isLocal(tab)) { openFolder([{ id: catalog.ids[tab], title: TABS[tab] }]); return; }
  Object.assign(library, { path: [], items: [], next: 0, total: 0, query: '', error: '', loading: false, ticket: library.ticket + 1 });
  $('library-search').value = '';
  renderTabs();
  renderLibrary();
}

/** 記下目前這一層，之後回來時不必重讀。 */
function remember() {
  const here = library.path.at(-1);
  if (!here || library.query || library.loading || library.error) return;
  levels.set(here.id, { items: library.items, next: library.next, total: library.total, top: $('library-panel').scrollTop });
}

function openFolder(path) {
  remember();
  const { id } = path.at(-1);
  const back = library.path[path.length - 1]?.id === id && levels.get(id); // 回到走過的某一層
  // 點選的卡片會被換掉；用鍵盤操作時，把焦點留在內容區，才能接著往下走。
  if ($('library-panel').contains(document.activeElement)) $('library-panel').focus();
  Object.assign(library, { path, query: '', items: [], next: 0, total: 0 });
  $('library-search').value = '';
  $('library-panel').scrollTop = 0;
  renderTabs();
  if (!back) return loadLibrary();
  const { top, ...level } = back;
  Object.assign(library, level, { loading: false, error: '', ticket: library.ticket + 1 });
  renderLibrary();
  $('library-panel').scrollTop = top;
  return undefined;
}

const canGoUp = () => Boolean(library.query) || library.path.length > 1;
function goUp() {
  if (!canGoUp()) return;
  const left = library.query ? '' : library.path.at(-1).id;
  if (!library.query) openFolder(library.path.slice(0, -1));
  else if (library.path.length) openFolder(library.path);
  else openTab(library.tab);
  // 焦點回到剛才離開的資料夾，方便接著看下一個。
  const from = [...$('library-panel').querySelectorAll('[data-id]')].find((n) => n.dataset.id === left);
  (from?.querySelector('.main') || $('library-panel')).focus({ preventScroll: true });
}

function search(text) {
  const query = text.trim();
  if (!query) { if (library.query) openTab(library.tab); return; }
  remember();
  if (!library.path.length) library.path = [{ id: '0', title: TABS.folders }];
  Object.assign(library, { query, items: [], next: 0, total: 0 });
  renderTabs();
  loadLibrary();
}

async function loadLibrary() {
  const ticket = ++library.ticket;
  library.loading = true;
  library.error = '';
  renderLibrary();
  try {
    const result = library.query
      ? await api.search(catalog.server, library.query, library.next)
      : await api.browse(catalog.server, library.path.at(-1).id, library.next);
    if (ticket !== library.ticket) return;
    library.items.push(...result.items);
    library.next += result.returned;
    library.total = result.returned ? result.total : library.next;
    library.limited = Boolean(result.limited);
  } catch (e) {
    if (ticket !== library.ticket) return;
    library.error = library.query ? t('搜尋失敗：{0}', e.message) : t('讀取失敗：{0}', e.message);
  }
  library.loading = false;
  renderLibrary();
}

function itemRow(item) {
  const tools = item.playable ? [
    iconButton('play', t('立即播放'), () => enqueue(item, 'now'), { action: 'now' }),
    iconButton('playnext', t('排在下一首'), () => enqueue(item, 'next'), { action: 'next' }),
    iconButton('plus', t('加到佇列最後'), () => enqueue(item, 'end'), { action: 'end' }),
  ] : [];
  return row({
    id: item.id, title: item.title, detail: [item.artist, item.album !== item.title ? item.album : ''].filter(Boolean).join(' · '), time: item.duration, art: item.art,
    label: CLICK_LABEL[state.settings.clickAction], disabled: !item.playable, onclick: () => enqueue(item, state.settings.clickAction), tools,
  });
}

/** 檔案管理員檢視的一列；點整列的任何地方都算點選名稱。 */
function fileRow(item) {
  const usable = item.isContainer || item.playable;
  const action = state.settings.clickAction;
  const title = item.title || t('未命名');
  const cell = (cls, text) => el('td', { class: cls, title: text }, text);
  return el('tr', { class: usable ? '' : 'off', data: { id: item.id } },
    el('td', {}, el('button', {
      type: 'button', class: 'main', disabled: !usable, title: t('{0}：{1}', item.isContainer ? t('開啟') : CLICK_LABEL[action], title), data: { action: 'main' },
      onclick: () => (item.isContainer ? openFolder([...library.path, item]) : enqueue(item, state.settings.clickAction)),
    }, icon(item.isContainer ? 'folder' : 'note'), el('span', {}, title))),
    cell('f-artist', item.artist), cell('f-album', item.album), cell('f-time', item.duration ? clock(item.duration) : ''),
    el('td', { class: 'f-tools' }, usable ? el('div', { class: 'tools' },
      iconButton('play', t('播放「{0}」', title), () => enqueue(item, 'now'), { action: 'now' }),
      iconButton('more', t('「{0}」的更多動作', title), (e) => openMenu(e.currentTarget, enqueueMenu(item)), { action: 'more' })) : ''));
}

/** 打開專輯或演出者時，上方顯示封面與整張播放的按鈕。 */
function renderFolder() {
  const box = $('folder');
  const item = !library.query && library.path.length > 1 ? library.path.at(-1) : null;
  box.hidden = !item;
  if (!item || box.dataset.id === item.id) return;
  box.dataset.id = item.id;
  const cover = picture('cover', item.art, 'disc');
  const detail = el('p', { class: 'dim' }, item.artist || ' ');
  const folder = { ...item, isContainer: true };
  const button = (text, mode, cls = '') => el('button', { type: 'button', class: cls, onclick: () => enqueue(folder, mode) }, text);
  box.replaceChildren(cover, el('div', {}, el('h2', {}, item.title), detail, el('div', { class: 'buttons' }, button(t('全部播放'), 'now', 'primary'), button(t('排在下一首'), 'next'), button(t('加到佇列最後'), 'end'))));
  peek(item.id).then((p) => { setArt(cover, p.art); detail.textContent = [item.artist, sizeText(p)].filter(Boolean).join(' · '); }, () => {});
}

function renderLibrary() {
  const local = isLocal(library.tab) && !library.query;
  const folders = library.tab === 'folders' && !library.query;
  const explorer = folders && Boolean(catalog.server) && state.settings.folderView === 'list';
  const crumbs = library.query
    ? [el('span', {}, library.loading ? t('「{0}」的搜尋結果', library.query) : t('「{1}」的搜尋結果（{0} 首）', library.total, library.query))]
    : library.path.map((p, i) => (i === library.path.length - 1
      ? el('span', { 'aria-current': 'location', title: p.title }, p.title)
      : el('button', { type: 'button', title: p.title, onclick: () => openFolder(library.path.slice(0, i + 1)) }, p.title)));
  $('crumbs').replaceChildren(...crumbs.map((c) => el('li', {}, c)));
  $('library-bar').hidden = !canGoUp() && !folders;
  $('library-up').disabled = !canGoUp();
  setText($('library-up').querySelector('span'), library.query ? t('返回') : t('回上一層'));
  $('folder-view').hidden = !folders;
  for (const b of $('folder-view').children) b.setAttribute('aria-pressed', String(b.dataset.mode === state.settings.folderView));
  $('view-library').classList.toggle('explorer', explorer);
  $('tree').hidden = !explorer;
  const full = state.settings.folderNames === 'full';
  $('full-names').hidden = !explorer;
  $('full-names').setAttribute('aria-pressed', String(full));
  $('view-library').classList.toggle('full-names', explorer && full);
  $('tree-splitter').hidden = !explorer;
  if (explorer) setTreeWidth(state.settings.treeWidth);
  if (explorer) showTree([{ ...library.path[0], title: state.servers.find((s) => s.udn === catalog.server)?.name }, ...library.path.slice(1)], (path) => openFolder([library.path[0], ...path.slice(1)]));
  if (library.path.length < 2 || library.query) $('folder').dataset.id = '';
  renderFolder();

  fillRows($('file-rows'), explorer ? library.items.map(fileRow) : []);
  $('library-files').hidden = !explorer || !library.items.length;
  $('library-files').classList.toggle('plain', library.items.every((i) => i.isContainer));
  fillRows($('library-grid'), explorer ? [] : local ? localTiles(library.tab)
    : library.items.filter((i) => i.isContainer).map((item) => itemTile(item, library.path.length > 1 ? 'albums' : library.tab, (x) => openFolder([...library.path, x]))));
  fillRows($('library-rows'), local || explorer ? [] : library.items.filter((i) => !i.isContainer).map(itemRow));
  markRadio();

  let hint = '';
  const empty = !library.items.length;
  if (local) hint = lists[library.tab].length ? '' : EMPTY[library.tab];
  else if (!catalog.server) hint = NO_SERVER;
  else if (library.error) hint = library.error;
  else if (catalog.loading || (library.loading && empty)) hint = library.query ? t('搜尋中…第一次搜尋可能要先讀取整份曲目清單，曲目多時會久一點。') : t('讀取中…');
  else if (empty) hint = library.query ? t('沒有符合的曲目。') : library.path.length > 1 ? t('這個資料夾是空的。') : EMPTY[library.tab] || t('這個分類是空的。');
  if (!library.loading && !library.error && library.query && library.limited) hint += t('這台伺服器的曲目太多，只搜尋了其中一部分。');
  $('library-hint').hidden = !hint;
  setText($('library-hint'), hint);
  $('library-more').hidden = local || library.next >= library.total || Boolean(library.error);
  $('library-more').disabled = Boolean(library.loading);
}

$('server').onchange = (e) => useServer(e.target.value, true);
$('library-form').addEventListener('submit', (e) => { e.preventDefault(); search($('library-search').value); });
$('shelf-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('shelf-search').value;
  if (!text.trim()) return;
  $('shelf-search').value = '';
  showView('library');
  $('library-search').value = text;
  $('library-search').focus();
  search(text);
});
$('library-more').onclick = loadLibrary;
$('library-up').onclick = goUp;
for (const b of $('folder-view').children) {
  b.onclick = async () => {
    const saved = await run(api.saveSettings({ folderView: b.dataset.mode }));
    if (saved) { state.settings = saved; renderLibrary(); }
  };
}
$('full-names').onclick = async () => {
  const saved = await run(api.saveSettings({ folderNames: state.settings.folderNames === 'full' ? 'short' : 'full' }));
  if (saved) { state.settings = saved; renderLibrary(); }
};

// 資料夾樹與清單之間的分隔線：拖曳或用方向鍵調整資料夾樹的寬度，按兩下回到依視窗大小自動決定。
// （renderLibrary 可能在這段執行前就被呼叫，所以下面三個用函式宣告，不依賴後面才定義的常數）
const splitter = $('tree-splitter');
const MIN_TREE = 160;
function treeNow() { return Math.round($('tree').getBoundingClientRect().width); }
function treeMax() { return Math.max(160, Math.min(640, $('tree').parentElement.clientWidth - 420)); } // 清單至少留 420 像素，名稱欄才不會被擠成一長條
function setTreeWidth(px) {
  const body = $('tree').parentElement;
  if (px) body.style.setProperty('--tree-w', `${Math.min(px, treeMax())}px`);
  else body.style.removeProperty('--tree-w');
  Object.entries({ 'aria-valuemin': 160, 'aria-valuemax': treeMax(), 'aria-valuenow': treeNow() }).forEach(([k, v]) => $('tree-splitter').setAttribute(k, v));
}
let saveWidth;
function resizeTree(px) {
  const width = px ? Math.min(treeMax(), Math.max(MIN_TREE, Math.round(px))) : 0;
  setTreeWidth(width);
  clearTimeout(saveWidth); // 拖曳時不用每一步都存
  saveWidth = setTimeout(async () => {
    const saved = await run(api.saveSettings({ treeWidth: width }));
    if (saved) state.settings = saved;
  }, 400);
}
splitter.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const start = e.clientX;
  const width = treeNow();
  const move = (ev) => resizeTree(width + ev.clientX - start);
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add('dragging');
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('lostpointercapture', () => {
    splitter.classList.remove('dragging');
    splitter.removeEventListener('pointermove', move);
  }, { once: true });
});
splitter.addEventListener('dblclick', () => resizeTree(0));
splitter.addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 64 : 16;
  const px = { ArrowLeft: treeNow() - step, ArrowRight: treeNow() + step, Home: MIN_TREE, End: treeMax() }[e.key];
  if (px === undefined) return;
  e.preventDefault();
  resizeTree(px);
});

// 和檔案總管相同的快速鍵，以及滑鼠側邊的「上一頁」鍵。
const browsing = () => state.view === 'library' && !document.querySelector('dialog[open]') && !$('menu').matches(':popover-open');
document.addEventListener('keydown', (e) => {
  if (!browsing() || e.ctrlKey || e.metaKey || e.target.matches('input, textarea, select')) return;
  if (e.altKey ? !['ArrowUp', 'ArrowLeft'].includes(e.key) : e.key !== 'Backspace') return;
  e.preventDefault();
  goUp();
});
document.addEventListener('mouseup', (e) => { if (e.button === 3 && browsing()) { e.preventDefault(); goUp(); } });
