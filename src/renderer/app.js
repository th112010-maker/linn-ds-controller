// 進入點：導覽、播放器清單、系統頁、設定，以及接收主程序推送的狀態。
import { $, el, fillRows, openMenu, run, setText } from './ui.js';
import { t, language } from './i18n.js';
import { api, state, lists, current, statusOf } from './state.js';
import { renderPlayer, renderTime, renderQueue, markQueue, renderClickAction, renderSide, resetPlayer, pressMediaKey, onMoved } from './player.js';
import { renderServers, playerChanged, localListChanged, markRadio, onShowView } from './library.js';
import { renderSchedules } from './schedule.js';
import { castChanged } from './cast.js';
import { checkCast, render as renderSound, renderYouTube } from './youtube.js';
import { renderUpdate } from './update.js';
import './queues.js';

const linns = () => state.devices.filter((d) => !d.local); // 不含「這台電腦」

// ---- 導覽 -----------------------------------------------------------------

const navButtons = [...document.querySelectorAll('.nav [data-view]')];

function showView(view) {
  const before = state.view;
  state.view = view;
  for (const b of navButtons) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    $(`view-${b.dataset.view}`).hidden = b.dataset.view !== view;
  }
  if (view === 'queue' || before === 'queue') renderQueue();
  renderPlayer();
  renderSystem();
  renderSchedules();
  renderYouTube();
}
onShowView(showView);
onMoved(() => syncLists());
for (const b of navButtons) b.onclick = () => showView(b.dataset.view);
$('mini-track').onclick = () => { showView('now'); navButtons[0].focus(); };

// ---- 播放器 ---------------------------------------------------------------

function select(udn) {
  if (state.selected === udn) return;
  state.selected = udn;
  Object.assign(lists, { udn: '', rev: {}, playlist: [], radio: [], pins: [] });
  resetPlayer();
  if (udn) run(api.select(udn));
  renderQueue();
  render();
  renderSound(); // YouTube 的聲音跟著播放器走
  playerChanged();
}

$('players').onclick = () => openMenu($('players'), [
  ...state.devices.map((d) => ({
    text: d.room, detail: [d.modelName || d.name, statusOf(d)].filter(Boolean).join(' · '), checked: d.udn === state.selected, onclick: () => select(d.udn),
  })),
  { text: linns().length ? t('管理播放器…') : t('尋找或加入播放器…'), icon: 'speaker', onclick: () => showView('system') },
]);

async function syncLists() {
  const d = current();
  if (!d || lists.busy || lists.moving) return;
  const changed = lists.udn !== d.udn || ['playlist', 'radio', 'pins'].some((k) => lists.rev[k] !== d.rev[k]);
  if (!changed) return;
  lists.busy = true;
  try {
    const next = await api.lists(d.udn);
    if (state.selected === d.udn && !lists.moving) { // 讀取期間又移動了曲目就不用，移動完會再讀一次
      const before = { ...lists.rev, udn: lists.udn };
      Object.assign(lists, next, { udn: d.udn });
      const fresh = before.udn !== d.udn;
      if (fresh || before.playlist !== next.rev.playlist) renderQueue();
      if (fresh || before.radio !== next.rev.radio || before.pins !== next.rev.pins) localListChanged();
    }
  } catch (e) {
    console.error(e);
  } finally {
    lists.busy = false;
  }
  syncLists();
}

// ---- 系統頁 ---------------------------------------------------------------

function renderSystem() {
  if (state.view !== 'system') return;
  const button = (text, action, name, onclick) => el('button', { type: 'button', 'aria-label': t('{0}「{1}」', text, name), onclick, data: { action } }, text);
  fillRows($('rooms'), state.devices.map((d) => {
    const on = d.udn === state.selected;
    const playing = d.online && !d.standby && d.transport.live ? d.track.title : '';
    return el('li', { class: on ? 'selected' : '', data: { id: d.udn } },
      el('span', { class: d.online ? 'dot on' : 'dot' }),
      el('div', {}, el('b', {}, d.room), el('p', {}, [d.modelName || d.name, d.host, d.firmware.version ? t('韌體 {0}', d.firmware.version) : ''].filter(Boolean).join(' · ')),
        el('p', {}, [statusOf(d), playing].filter(Boolean).join(t('：')))),
      on ? el('span', { class: 'dim' }, t('使用中')) : button(t('切換到'), 'use', d.room, () => select(d.udn)),
      d.local ? null : button(t('移除'), 'remove', d.room, () => run(api.forget(d.udn))));
  }));
  $('rooms-hint').hidden = linns().length > 0;
  fillRows($('servers'), state.servers.map((s) => el('li', { data: { id: s.udn } },
    el('div', {}, el('b', {}, s.name), el('p', {}, [s.modelName, s.host].filter(Boolean).join(' · '))),
    button(t('移除'), 'remove', s.name, () => run(api.forget(s.udn))))));
  $('servers-hint').hidden = state.servers.length > 0;
}

function renderScan() {
  const s = state.scan;
  $('nav-scan').hidden = !s.running;
  for (const bar of document.querySelectorAll('.scan-progress')) { bar.max = s.total || 1; bar.value = s.done || 0; }
  setText($('scan'), s.running ? t('停止掃描') : t('重新掃描'));
  setText($('scan-text'), s.running ? t('正在掃描 {0}', (state.settings.scanRanges || []).join(t('、'))) : s.message || '');
  setText($('welcome-title'), s.running ? t('正在尋找 LINN 播放器') : t('還沒有找到 LINN 播放器'));
  setText($('welcome-text'), s.running
    ? t('找到後會自動開啟。知道 IP 的話也可以直接加入。')
    : t('確認播放器已開機並連上網路。如果在不同網段，請設定要掃描的網段，或直接輸入播放器的 IP。'));
}
$('scan').onclick = () => run(state.scan.running ? api.cancelScan() : api.scan());

async function addManual(text, output) {
  output.textContent = t('正在連線…');
  try {
    const added = await api.addManual(text);
    output.textContent = t('已加入 {0}', added.map((a) => a.name).join(t('、')));
    return added;
  } catch (e) {
    output.textContent = e.message;
    return null;
  }
}
$('manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await addManual($('manual').value, $('manual-result'))) $('manual-form').reset();
});
$('quick-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const added = await addManual($('quick-ip').value, $('quick-error'));
  const player = added?.find((a) => a.kind === 'renderer');
  if (player) select(player.udn);
});

// ---- 設定 -----------------------------------------------------------------

// 黑色機身或銀色機身（metal.css）；「跟隨系統」時依系統的深淺色決定。
const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => {
  const { theme } = state.settings;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.finish = theme === 'dark' || (theme === 'system' && darkScheme.matches) ? 'black' : 'silver';
  root.dataset.platform = state.platform || 'desktop';
};
darkScheme.addEventListener('change', applyTheme);

function openSettings() {
  const s = state.settings;
  $('ranges').value = s.scanRanges.join('\n');
  $('scan-on-start').checked = s.scanOnStart;
  $('linn-only').checked = s.linnOnly;
  $('auto-update').checked = s.autoUpdate;
  renderUpdate();
  $('volume-cap').value = s.volumeCap;
  $('media-keys').checked = s.mediaKeys;
  $('media-keys-busy').hidden = true;
  if (s.mediaKeys && state.platform !== 'android') api.mediaKeysReady().then((ready) => { $('media-keys-busy').hidden = ready; }, () => {});
  $('theme').value = s.theme;
  $('language').value = s.language;
  $('linn-port').value = s.linnPort;
  $('event-port').value = s.eventPort;
  $('cast-port').value = s.castPort;
  $('cast-mode').value = s.castMode;
  $('songcast-latency').value = s.songcastLatency;
  $('settings-error').textContent = '';
  $('settings').showModal();
}
$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const before = state.settings.scanRanges.join();
  try {
    state.settings = await api.saveSettings({
      scanRanges: $('ranges').value.split(/[\n,;]+/), scanOnStart: $('scan-on-start').checked, linnOnly: $('linn-only').checked, autoUpdate: $('auto-update').checked,
      volumeCap: $('volume-cap').value, mediaKeys: $('media-keys').checked, theme: $('theme').value, language: $('language').value, linnPort: $('linn-port').value, eventPort: $('event-port').value, castPort: $('cast-port').value, castMode: $('cast-mode').value, songcastLatency: $('songcast-latency').value,
    });
  } catch (err) {
    $('settings-error').textContent = err.message;
    return;
  }
  applyTheme();
  $('settings').close();
  if (state.settings.scanRanges.join() !== before) await run(api.scan());
  if ((await api.state()).language !== language) reload('open-settings');
});

/** 換語言後重新載入介面，所有文字一次換好；播放器的連線在主程序，不受影響。 */
function reload(focus) {
  sessionStorage.setItem('return', JSON.stringify({ view: state.view, focus }));
  api.reload();
}
$('switch-language').onclick = async () => {
  if (await run(api.saveSettings({ language: language === 'en' ? 'zh-Hant' : 'en' }))) reload('switch-language');
};

$('settings-cancel').onclick = () => $('settings').close();
$('open-settings').onclick = openSettings;
$('welcome-settings').onclick = openSettings;
$('welcome-computer').onclick = () => select(state.devices.find((d) => d.local).udn);

// ---- 啟動 -----------------------------------------------------------------

function render() {
  if (!current()) {
    const remembered = state.devices.find((d) => d.udn === state.settings.selected);
    const next = remembered || linns().find((d) => d.online) || linns()[0]; // 「這台電腦」只在使用者自己選過時才自動選
    if (next) { select(next.udn); return; }
    if (state.selected) { select(''); return; }
  }
  renderPlayer();
  renderSystem();
  markQueue();
  markRadio();
  syncLists();
}

api.on('devices', (devices) => { state.devices = devices; checkCast(); render(); });
api.on('cast', castChanged);
api.on('servers', (servers) => { state.servers = servers; renderServers(); renderSystem(); });
api.on('schedules', (schedules) => { state.schedules = schedules; renderSchedules(); });
api.on('media-key', pressMediaKey);
api.on('scan', (scan) => { state.scan = scan; renderScan(); });

Object.assign(state, await api.state(), { selected: '' });
applyTheme();
// 按鈕用對方的語言寫，看不懂目前介面的人才找得到。
const other = language === 'en' ? { lang: 'zh-Hant', text: '繁體中文', title: '切換為繁體中文' } : { lang: 'en', text: 'English', title: 'Switch to English' };
Object.assign($('switch-language'), { lang: other.lang, title: other.title }).querySelector('span').textContent = other.text;
const back = JSON.parse(sessionStorage.getItem('return') || 'null');
sessionStorage.removeItem('return');
$('version').textContent = t('版本 {0}', state.version);
Object.assign($('nav-version'), { textContent: t('版本 {0}', state.version) }).dataset.short = state.version; // 窄視窗只顯示版本號
showView(back?.view || 'now');
renderClickAction();
renderSide();
render();
renderQueue();
renderServers();
renderScan();
if (back) $(back.focus).focus();
setInterval(renderTime, 500);
setInterval(renderSchedules, 60000); // 「今天」「明天」會隨時間改變
