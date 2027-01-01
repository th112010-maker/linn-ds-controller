// YouTube 頁裡的 YouTube Music 與 YouTube 網站：位置、導覽列，以及把網站的聲音接到 LINN。
// 網站本身由主程序管理（見 main/site.js），這裡只決定要顯示哪一個、放在哪裡。
import { $, confirm, openMenu, run, setText, toast } from './ui.js';
import { t } from './i18n.js';
import { api, state } from './state.js';
import { capturing, castingTo, explainCastError, startCast, stopCast } from './cast.js';

const NAMES = { music: 'YouTube Music', video: 'YouTube' };
const media = { music: null, video: null };
const pages = { music: null, video: null }; // 各網站的網址與載入狀態；null 表示還沒開啟
const muted = {};
let active = ''; // 正在播放（或最後播放）的網站
let connecting = false;
let note = '';
let changed = () => {};

/** 選了「這台電腦」時，YouTube 的聲音也留在電腦。 */
export const toLinn = () => state.castSupported && state.settings.castTo === 'linn' && !player()?.local;
export const mode = () => state.settings.youtubeView;
const tell = (action, value, name = active) => { api.siteAct(name, action, value).catch(() => {}); };
const player = () => state.devices.find((d) => d.udn === state.selected);
const onAir = (name) => Boolean(state.cast?.connected && capturing() === name);

/** 聲音要送到 LINN 時，在接好之前網站都保持靜音，電腦喇叭才不會先響起來。 */
export function syncMute() {
  for (const name of Object.keys(pages)) {
    if (!pages[name]) continue;
    const quiet = toLinn() && !onAir(name);
    if (muted[name] === quiet) continue;
    muted[name] = quiet;
    tell('mute', quiet, name);
  }
}

/** 先接好 LINN 再繼續播，開頭才不會漏掉。 */
async function connect() {
  if (connecting) return;
  connecting = true;
  const name = active;
  note = t('正在連接 LINN…');
  tell('pause', undefined, name);
  changed();
  let ok = false;
  try {
    await startCast(name);
    ok = active === name;
  } catch (e) {
    if (!explainCastError(e)) toast(e.message, true);
  }
  connecting = false;
  note = '';
  syncMute();
  if (ok) tell('play', undefined, name);
  changed();
}

/** 與合輯相同的操作，播放鍵不必分辨是誰在播。 */
export const site = {
  get now() { return active && media[active] ? { ...media[active], album: media[active].album || NAMES[active], note } : null; },
  get going() { return Boolean(site.now && site.now.status !== 'Paused'); },
  pause() { if (active) tell('pause'); },
  async resume() {
    if (player()?.local && state.cast) await stopCast(); // 剛從 LINN 換成這台電腦
    if (toLinn() && !(castingTo(player()) && onAir(active))) connect(); else tell('play');
  },
  toggle() { if (site.going) site.pause(); else site.resume(); },
  next() { tell('next'); },
  previous() { tell('previous'); },
  seek(seconds) { tell('seek', seconds); Object.assign(media[active], { seconds, time: Date.now() }); },
  close() { site.pause(); active = ''; if (state.cast) stopCast(); changed(); },
  fullVolume() { tell('volume'); },
};

function heard(name, now, onStart) {
  const before = media[name];
  media[name] = now && { ...now, time: Date.now() };
  if (now && now.status !== 'Paused' && active !== name) {
    site.pause(); // 兩個網站不同時播
    active = name;
  }
  if (active !== name) return;
  if (now?.status === 'Playing') {
    onStart(before?.status !== 'Playing');
    if (connecting) tell('pause'); else if (toLinn() && !onAir(name)) connect();
  }
  if (!before || !now || ['title', 'artist', 'art', 'status', 'duration', 'volume', 'quiet'].some((k) => before[k] !== now[k])) changed();
}

/** @param fn 狀態改變時更新畫面 @param onStart 網站播放時，讓合輯停下來；fresh 表示剛開始播 */
export function watchSite(fn, onStart) {
  changed = fn;
  api.on('site', (m) => {
    if (m.type === 'media') { heard(m.name, m.media, onStart); return; }
    if (m.type === 'leave') { $(`mode-${m.name}`).focus(); return; }
    pages[m.name] = m.type === 'address' ? { url: m.url, back: m.back, forward: m.forward } : { ...pages[m.name], failed: true };
    renderSite();
  });
}

// ---- 位置與導覽列 ---------------------------------------------------------

const box = $('site');
let placed = '';

/** 網站疊在介面上面，所以選單或對話框打開時要先讓開。 */
function covered(r) {
  return [...document.querySelectorAll('dialog[open], [popover]:popover-open')].some((x) => {
    if (x.id === 'toasts') return false; // 通知放在右側欄，不會重疊
    if (x.matches('dialog')) return true;
    const b = x.getBoundingClientRect();
    return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
  });
}

function place() {
  const r = box.getBoundingClientRect();
  const on = state.view === 'youtube' && mode() !== 'albums' && r.width > 0 && !pages[mode()]?.failed && !covered(r);
  const next = JSON.stringify(on ? [mode(), [r.x, r.y, r.width, r.height]] : ['', null]);
  if (next === placed) return;
  placed = next;
  if (on) pages[mode()] ??= {};
  api.siteShow(...JSON.parse(next)).then(syncMute, () => {});
}
new ResizeObserver(place).observe(box);
addEventListener('resize', place);
document.addEventListener('toggle', place, true);

/** 網域加亮、其餘變淡，登入前容易核對是不是 YouTube 或 Google 的網址。 */
function showAddress(url) {
  let u = null;
  try { u = url && new URL(url); } catch { /* 還沒有網址 */ }
  $('site-lock').hidden = u?.protocol !== 'https:';
  setText($('site-host'), u ? u.hostname : '');
  setText($('site-path'), u ? `${u.pathname === '/' ? '' : u.pathname}${u.search}` : '');
  $('site-address').title = url || '';
}

export function renderSite() {
  const name = mode();
  const on = name !== 'albums';
  for (const b of $('youtube-tabs').children) {
    const selected = b.dataset.key === name;
    b.setAttribute('aria-selected', String(selected));
    b.toggleAttribute('focusgroupstart', selected);
  }
  $('site-tools').hidden = !on;
  box.hidden = !on;
  if (on) {
    const page = pages[name] || {};
    showAddress(page.url);
    $('site-back').disabled = !page.back;
    $('site-forward').disabled = !page.forward;
    box.setAttribute('aria-labelledby', `mode-${name}`);
    setText($('site-hint'), page.failed ? t('連不到 {0}，請檢查網路。', NAMES[name]) : page.url ? '' : t('正在開啟 {0}…', NAMES[name]));
    $('site-retry').hidden = !page.failed;
  }
  place();
}

export async function setMode(key) {
  const saved = await run(api.saveSettings({ youtubeView: key }));
  if (saved) state.settings = saved;
}

for (const action of ['back', 'forward', 'home', 'reload']) $(`site-${action}`).onclick = () => tell(action, undefined, mode());
$('site-retry').onclick = () => { pages[mode()] = {}; renderSite(); tell('reload', undefined, mode()); };
$('site-more').onclick = () => openMenu($('site-more'), [
  { text: t('用瀏覽器開啟這一頁'), icon: 'globe', onclick: () => tell('outside', undefined, mode()) },
  { text: t('登出並清除 YouTube 資料…'), icon: 'close', onclick: signOut },
]);

async function signOut() {
  if (!await confirm(t('登出 YouTube？'), t('會清除這個程式裡的 YouTube 登入與瀏覽資料。你的帳號、播放清單，以及平常用的瀏覽器都不受影響。'), t('登出並清除'))) return;
  site.close();
  await run(api.siteClear());
  for (const name of Object.keys(pages)) { pages[name] = null; media[name] = null; delete muted[name]; }
  placed = '';
  renderSite();
}

// 網站是另一個網頁，Tab 鍵走不進去；用 F6 在控制器和網站之間切換。
document.addEventListener('keydown', (e) => {
  if (e.key !== 'F6' && !(e.key === 'Enter' && e.target === box)) return;
  if (state.view !== 'youtube' || mode() === 'albums') return;
  e.preventDefault();
  tell('focus', undefined, mode());
});
