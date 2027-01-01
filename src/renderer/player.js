// 播放畫面、右側的播放器資訊與佇列、底部音量列、控制頁。
import { $, el, icon, iconButton, setIcon, setText, setLabel, clock, syncRange, confirm, fillRows, showImage, row, openMenu, run } from './ui.js';
import { t } from './i18n.js';
import { api, state, lists, current, command, statusOf } from './state.js';
import { castingTo } from './cast.js';
import { cancelDrag, grip, sortable } from './reorder.js';

const dragging = new Set();
const acts = (name) => document.querySelectorAll(`[data-act="${name}"]`);
const NETWORK_SOURCES = ['Playlist', 'Radio', 'Receiver', 'UpnpAv', 'Spotify', 'Raop'];
const SOURCE_ICONS = { Playlist: 'queue', Radio: 'radio', Receiver: 'group', UpnpAv: 'network', NetAux: 'network' };

export const resetPlayer = () => dragging.clear();

// ---- 正在播放 -------------------------------------------------------------

export function renderPlayer() {
  const d = current();
  $('hero').hidden = !d;
  $('welcome').hidden = Boolean(d);
  $('browse').hidden = !d;
  $('mini').hidden = !d || state.view === 'now' || !$('video').hidden; // 播影片時底部改顯示影片
  $('modes').hidden = !d || state.view === 'now'; // 正在播放頁的播放鍵旁邊已經有隨機與重複
  renderDevice(d);
  renderRail(d);
  renderControl(d);
  renderVolume(d);

  const transport = d?.transport;
  const usable = Boolean(d?.online);
  const pausing = transport?.live && transport.canPause;
  for (const b of acts('toggle')) {
    setIcon(b, transport?.live ? (pausing ? 'pause' : 'stop') : 'play');
    setLabel(b, transport?.live ? (pausing ? t('暫停') : t('停止')) : t('播放'));
    b.disabled = !usable || !transport.controllable;
  }
  for (const b of acts('next')) b.disabled = !usable || !transport.canNext;
  for (const b of acts('previous')) b.disabled = !usable || !transport.canPrevious;
  for (const [name, can, on] of [['repeat', transport?.canRepeat, transport?.repeat], ['shuffle', transport?.canShuffle, transport?.shuffle]]) {
    for (const b of acts(name)) {
      b.disabled = !usable || !can;
      b.setAttribute('aria-pressed', String(Boolean(on)));
    }
  }
  if (!d) return;

  const source = d.sources[d.sourceIndex];
  const external = !NETWORK_SOURCES.includes(source?.type);
  let title = d.track.title;
  if (d.standby) title = t('待機中');
  else if (!title) title = external ? source?.name || '' : d.playlist.count ? t('尚未播放') : t('沒有曲目');
  const artist = d.standby ? '' : d.track.streamTitle || d.track.artist;
  setText($('kicker'), !d.online ? t('離線，正在重新連線') : transport.state === 'Playing' ? t('正在播放') : statusOf(d));
  setText($('title'), title);
  $('title').title = title;
  setText($('artist'), artist);
  setText($('album'), d.standby || d.track.album === d.track.title ? '' : d.track.album);
  showImage($('art'), d.standby ? '' : d.track.art);
  setText($('mini-title'), title);
  setText($('mini-artist'), artist || d.room);
  showImage($('mini-art'), d.standby ? '' : d.track.art);
  renderTime();
}

export function renderTime() {
  const d = current();
  if (!d || dragging.has('seek')) return;
  const { duration, seconds, at } = d.time;
  const drift = d.transport.state === 'Playing' && d.online && at ? Math.min((Date.now() - at) / 1000, 10) : 0;
  const now = duration ? Math.min(seconds + drift, duration) : seconds + drift;
  const seek = $('seek');
  seek.disabled = !d.online || !duration || !d.transport.canSeek;
  syncRange(seek, duration ? Math.floor(now) : 0, duration || 1);
  seek.setAttribute('aria-valuetext', clock(now));
  setText($('elapsed'), clock(now));
  setText($('duration'), duration ? clock(duration) : '');
}

// ---- 音量 -----------------------------------------------------------------

/** LINN 的音量值換算成分貝；裝置沒有提供換算資料就不顯示。 */
const decibels = (v, value) => (v.step && v.unity ? `${((value - v.unity) * v.step).toFixed(1).replace('-', '−')} dB` : '');

function showLevel(v, value) {
  setText($('level'), String(value));
  setText($('db'), v.mute ? t('靜音中') : decibels(v, value));
  $('volume').setAttribute('aria-valuetext', [value, decibels(v, value)].filter(Boolean).join(t('，')));
}

function renderVolume(d) {
  const v = d?.volume;
  $('volume-row').hidden = !v;
  $('no-volume').hidden = !d || Boolean(v);
  if (!v) return;
  $('volume-row').classList.toggle('muted', v.mute);
  for (const id of ['mute', 'vol-down', 'vol-up', 'volume']) $(id).disabled = !d.online;
  setIcon($('mute'), v.mute ? 'mute' : 'volume');
  setLabel($('mute'), v.mute ? t('取消靜音') : t('靜音'));
  $('mute').setAttribute('aria-pressed', String(v.mute));
  setText($('limit'), v.via ? t('由 {0} 控制', v.via) : t('上限 {0}', v.limit));
  if (dragging.has('volume')) return;
  // 若在別處被調到上限以上，滑桿要能顯示實際值。
  syncRange($('volume'), v.value, Math.max(v.limit, v.value));
  showLevel(v, v.value);
}

// ---- 播放器資訊 -----------------------------------------------------------

const firstOnline = new Map();
function onlineSince(udn) {
  if (!firstOnline.has(udn)) firstOnline.set(udn, Date.now());
  return firstOnline.get(udn);
}

// 從這台電腦送出的聲音（見 core/songcast.js、core/caster.js）；播放器回報的可能是上一首的格式。
const SENT = { codec: 'PCM', lossless: true, sampleRate: 48000, bitDepth: 24, bitRate: 48000 * 24 * 2 };

function renderDevice(d) {
  const sent = castingTo(d) && d.online && !d.standby;
  const f = sent ? SENT : d?.online && !d.standby && d.format.codec ? d.format : null;
  const lossyDepth = f && !f.lossless; // 壓縮格式回報的位元深度是解碼後的值，顯示出來會誤導
  setText($('model'), d ? d.modelName || d.name : t('播放器'));
  setText($('room'), d?.room || '—');
  $('room').title = d?.room || '';
  // 照片由播放器自己提供；LINN 同時處理不了太多連線，等連線穩定（已讀到韌體或過了幾秒）再載入。
  const settled = d?.online && (d.firmware.version || Date.now() - onlineSince(d.udn) > 6000);
  if (!d || settled || $('photo').dataset.url !== d.image) showImage($('photo'), settled ? d.image : '');
  const source = d?.sources[d.sourceIndex];
  setText($('source-name'), source?.name || '—');
  $('source').disabled = !d?.online;
  setText($('f-format'), f?.sampleRate ? `${f.bitDepth && !lossyDepth ? `${f.bitDepth} bit / ` : ''}${f.sampleRate / 1000} kHz` : '—');
  setText($('f-codec'), f ? (f.lossless ? t('{0}（無損）', f.codec) : f.codec) : '—');
  $('f-codec').title = sent ? t('由這台電腦送出，傳送時不再壓縮。YouTube 的聲音本身是有損壓縮。') : '';
  setText($('f-rate'), f?.bitRate ? `${Math.round(f.bitRate / 1000).toLocaleString()} kbps` : '—');
  setText($('f-firmware'), d?.firmware.version ? (d.firmware.latest ? t('{0}（最新版）', d.firmware.version) : d.firmware.version) : '—');
  setText($('f-link'), !d ? '—' : d.online ? (d.local ? t('電腦的音效輸出') : t('已連線 {0}', d.host)) : t('離線'));
  $('f-link').classList.toggle('good', Boolean(d?.online));
  $('f-link').parentElement.title = d?.online && !d.local ? { events: t('播放器會即時通知變更'), polling: t('每秒讀取一次狀態'), mixed: t('每秒讀取一次狀態') }[d.updateMode] : '';

  $('standby').hidden = !d || Boolean(d.local);
  for (const b of acts('standby')) b.disabled = !d?.online;
  $('standby').setAttribute('aria-pressed', String(Boolean(d?.online && !d.standby)));
  setLabel($('standby'), d?.standby ? t('從待機喚醒') : t('進入待機'));

  setText($('players-name'), d ? `${d.room} · ${d.modelName || d.name}` : t('尚未選擇播放器'));
  setText($('players-state'), d ? (d.online ? (d.standby ? t('待機') : d.local ? '' : t('已連線')) : t('離線')) : '');
  $('players').querySelector('.dot').classList.toggle('on', Boolean(d?.online));
}

const visibleSources = (d) => d.sources.filter((s) => s.visible || s.index === d.sourceIndex);
$('source').onclick = () => {
  const d = current();
  openMenu($('source'), visibleSources(d).map((s) => ({ text: s.name, checked: s.index === d.sourceIndex, onclick: () => command('setSource', s.index) })));
};

// ---- 控制頁 ---------------------------------------------------------------

function renderControl(d) {
  if (state.view !== 'control') return;
  $('control-hint').hidden = Boolean(d);
  $('control-body').hidden = !d;
  if (!d) return;
  const box = $('sources');
  const signature = JSON.stringify([visibleSources(d), d.sourceIndex, d.online]);
  if (box.dataset.signature !== signature) {
    box.dataset.signature = signature;
    fillRows(box, visibleSources(d).map((s) => el('li', { data: { id: s.index } },
      el('button', { type: 'button', class: 'main', disabled: !d.online, 'aria-pressed': String(s.index === d.sourceIndex), onclick: () => command('setSource', s.index), data: { action: 'main' } },
        icon(SOURCE_ICONS[s.type] || 'input'), el('span', {}, s.name), s.index === d.sourceIndex ? icon('check') : null))));
  }
  $('power').hidden = Boolean(d.local);
  setText($('power-text'), d.standby ? t('「{0}」正在待機。', d.room) : t('「{0}」已開機。', d.room));
  setText($('power-button'), d.standby ? t('從待機喚醒') : t('進入待機'));
  renderGroup(d);
}

function renderGroup(d) {
  const others = state.devices.filter((x) => x.udn !== d.udn && x.online && x.songcast.senderUri);
  const following = others.find((x) => x.songcast.senderUri === d.songcast.listeningTo);
  const listening = d.songcast.listeningTo;
  $('group').hidden = !d.features.receiver;
  const fromPc = castingTo(d) && state.cast.mode === 'songcast';
  setText($('group-text'), following ? t('正在跟著「{0}」播放。', following.room) : fromPc ? (state.platform === 'android' ? t('正在用 Songcast 接收這支手機的聲音。') : t('正在用 Songcast 接收這台電腦的聲音。')) : listening ? t('正在接收 Songcast。')
    : others.length ? t('讓「{0}」跟著另一個房間同步播放。', d.room) : t('找到其他房間的 LINN 播放器後，就可以同步播放。'));
  const signature = JSON.stringify([d.udn, others.map((x) => [x.udn, x.room]), listening]);
  if ($('group-buttons').dataset.signature === signature) return;
  $('group-buttons').dataset.signature = signature;
  const button = (text, onclick) => el('button', { type: 'button', onclick }, text);
  $('group-buttons').replaceChildren(
    ...others.filter((x) => x !== following).map((x) => button(t('跟著「{0}」播放', x.room), () => command('joinSongcast', x.udn))),
    ...(listening ? [button(following ? t('停止跟隨「{0}」', following.room) : t('離開 Songcast'), () => command('leaveSongcast'))] : []));
}

// ---- 播放佇列 -------------------------------------------------------------

const bars = () => el('span', { class: 'bars' }, el('span'), el('span'), el('span'), el('span'));

/** 右側是精簡版，「播放佇列」頁是完整版；同一時間只畫看得到的那一份。 */
export function renderQueue() {
  const full = state.view === 'queue';
  $('side').hidden = full;
  const tracks = lists.playlist;
  const key = queueKey();
  if (key === shownQueue) { markQueue(); return; } // 拖曳後畫面已經是新的順序，不必整份重畫
  shownQueue = key;
  cancelDrag();
  // 曲目的代號移動後可能改變（見 placeTrack），所以都從那一列目前的 data-id 讀取。
  const move = (r, step) => {
    const spot = step < 0 ? r.previousElementSibling : r.nextElementSibling?.nextElementSibling ?? null;
    if (r.parentElement.moveBefore) r.parentElement.moveBefore(r, spot); else r.parentElement.insertBefore(r, spot); // 較舊的 Android 沒有 moveBefore
    placeTrack(r.dataset.id, spot?.dataset.id || '');
  };
  const play = (r) => command('playTrack', Number(r.dataset.id));
  const remove = (r) => command('removeTrack', Number(r.dataset.id));
  fillRows($(full ? 'queue-rows' : 'side-rows'), tracks.map((track, i) => {
    const first = i === 0;
    const last = i === tracks.length - 1;
    const r = row({
      id: track.id, number: i + 1, title: track.title, art: track.art, label: t('播放'), onclick: () => play(r),
      detail: [track.artist, full && track.album !== track.title ? track.album : ''].filter(Boolean).join(' · '), time: full ? track.duration : 0,
      tools: full ? [
        Object.assign(iconButton('up', t('上移'), () => move(r, -1), { action: 'up' }), { disabled: first }),
        Object.assign(iconButton('down', t('下移'), () => move(r, 1), { action: 'down' }), { disabled: last }),
        iconButton('close', t('從佇列移除'), () => remove(r), { action: 'remove' }),
      ] : [iconButton('more', t('「{0}」的更多動作', track.title), (e) => openMenu(e.currentTarget, [
        { text: t('播放'), icon: 'play', onclick: () => play(r) },
        { text: t('上移'), icon: 'up', disabled: !r.previousElementSibling, onclick: () => move(r, -1) },
        { text: t('下移'), icon: 'down', disabled: !r.nextElementSibling, onclick: () => move(r, 1) },
        { text: t('從佇列移除'), icon: 'close', onclick: () => remove(r) },
      ]), { action: 'more' })],
    });
    r.firstChild.append(bars());
    if (state.platform !== 'android') r.prepend(grip(t('拖曳調整順序')));
    return r;
  }));
  markQueue(true);
}

let shownQueue = '';
const queueKey = () => JSON.stringify([state.view === 'queue', lists.udn, lists.playlist]);

const queueBox = () => $(state.view === 'queue' ? 'queue-rows' : 'side-rows');
const rowOf = (id) => [...queueBox().children].find((r) => r.dataset.id === String(id));

let moves = Promise.resolve();
let moved = () => {};
export const onMoved = (fn) => { moved = fn; };

/**
 * 先照新的順序顯示，再通知播放器；失敗就恢復原狀。一次只送一個，等前一個完成才送下一個：
 * 舊版的服務移動後會換掉曲目的代號，太早送就會用到舊的。期間不接收播放器的清單（lists.moving），才不會閃過搬到一半的樣子。
 */
function placeTrack(id, beforeId) {
  const { udn, playlist: old } = lists;
  const track = old.find((x) => String(x.id) === id);
  const next = old.filter((x) => x !== track);
  const at = beforeId ? next.findIndex((x) => String(x.id) === beforeId) : next.length;
  const after = next[at - 1];
  next.splice(at, 0, track);
  lists.playlist = next;
  shownQueue = queueKey();
  [...queueBox().children].forEach((r, i) => {
    setText(r.querySelector('.num'), String(i + 1));
    const [up, down] = ['up', 'down'].map((x) => r.querySelector(`[data-action="${x}"]`));
    if (!up) return;
    const focused = document.activeElement;
    up.disabled = i === 0;
    down.disabled = i === next.length - 1;
    if (focused === up && up.disabled) down.focus(); else if (focused === down && down.disabled) up.focus();
  });
  document.ariaNotify?.(t('「{0}」移到第 {1} 首', track.title, at + 1));
  lists.moving = (lists.moving || 0) + 1;
  moves = moves.then(async () => {
    const renamed = await run(api.command(udn, 'moveTrack', [track.id, after?.id || 0]).then((x) => x || {}));
    const last = !--lists.moving;
    if (renamed !== undefined) {
      const same = shownQueue === queueKey();
      for (const x of old) {
        const now = renamed?.[x.id];
        if (!now) continue;
        const r = lists.udn === udn && rowOf(x.id);
        x.id = now;
        if (r) r.dataset.id = now;
      }
      if (same) shownQueue = queueKey();
    } else if (lists.udn === udn) {
      lists.rev.playlist = -1; // 重新向播放器取得實際的順序
      if (last) { lists.playlist = old; renderQueue(); }
    }
    if (last) moved();
  });
}
for (const id of ['queue-rows', 'side-rows']) sortable($(id), placeTrack);

let shownTrack = null;
export function markQueue(force = false) {
  const d = current();
  const active = d?.sources[d.sourceIndex]?.type === 'Playlist';
  const id = active && d.playlist.currentId ? String(d.playlist.currentId) : '';
  const box = $(state.view === 'queue' ? 'queue-rows' : 'side-rows');
  let now = null;
  for (const r of box.children) {
    const on = r.dataset.id === id;
    if (on) now = r;
    r.classList.toggle('current', on);
    const main = r.querySelector('.main'); // 第一個子元素可能是拖曳用的把手
    if (on) main.setAttribute('aria-current', 'true'); else main.removeAttribute('aria-current');
  }
  // 換曲或換播放器時捲到目前的曲目；使用者正在操作清單時不要搶走捲動位置。
  const key = `${state.selected}/${id}/${box.id}`;
  if (now && (key !== shownTrack) && !box.matches(':hover, :focus-within')) {
    const scroller = box.closest('.scroll') || box;
    const above = now.previousElementSibling || now; // 留一首在上方，看得出前後順序
    scroller.scrollTop += above.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    shownTrack = key;
  } else if (force && !now) shownTrack = null;

  const count = d?.playlist.count || 0;
  for (const p of document.querySelectorAll('.queue-count')) setText(p, count ? t('{0} 首', count) : '');
  for (const b of document.querySelectorAll('.queue-clear')) b.hidden = !count;
  $('queue-save').hidden = !count;
  for (const p of document.querySelectorAll('.queue-hint')) {
    p.hidden = count > 0;
    setText(p, d ? t('佇列是空的。從音樂庫選擇曲目，就會出現在這裡。') : t('選擇播放器後，這裡會顯示播放佇列。'));
  }
}

for (const b of document.querySelectorAll('.queue-clear')) {
  b.onclick = async () => {
    const d = current();
    if (d && await confirm(t('清空播放佇列？'), t('「{1}」的 {0} 首曲目會從佇列移除，並停止播放。音樂檔案不受影響。', d.playlist.count, d.room), t('清空佇列'))) command('clearPlaylist');
  };
}

// ---- 操作 -----------------------------------------------------------------

const onAct = (name, fn) => { for (const b of acts(name)) b.onclick = fn; };
onAct('toggle', () => command('togglePlay'));
onAct('next', () => command('next'));
onAct('previous', () => command('previous'));
onAct('repeat', () => command('setRepeat', !current().transport.repeat));
onAct('shuffle', () => command('setShuffle', !current().transport.shuffle));
onAct('standby', () => command('setStandby', !current().standby));
$('mute').onclick = () => command('setMute', !current().volume.mute);
$('vol-down').onclick = () => command('stepVolume', -1);
$('vol-up').onclick = () => command('stepVolume', 1);

// 音樂庫與正在播放的瀏覽列各有一個按鈕，設定是同一個。
const CLICK_TEXT = { now: t('立即播放'), next: t('排在下一首'), end: t('加到佇列最後') };
const clickButtons = document.querySelectorAll('.click-action');
export function renderClickAction() {
  const text = t('點選：{0}', CLICK_TEXT[state.settings.clickAction]);
  for (const b of clickButtons) { setText(b.querySelector('span'), text); b.title = text; } // 窄視窗只剩圖示時看提示
}
for (const b of clickButtons) {
  b.onclick = () => openMenu(b, Object.entries(CLICK_TEXT).map(([key, text]) => ({
    text, checked: key === state.settings.clickAction,
    onclick: async () => { state.settings = await api.saveSettings({ clickAction: key }); renderClickAction(); },
  })));
}

// ---- 右側欄收合 -----------------------------------------------------------

/** 收合時只留一條窄邊，顯示播放器的名稱與音源，讓出寬度給音樂庫與 YouTube。 */
export function renderSide() {
  const closed = state.platform !== 'android' && state.settings.sidePanel === 'closed';
  document.querySelector('.app').classList.toggle('side-closed', closed);
  $('side-rail').hidden = !closed;
}
function renderRail(d) {
  $('rail-dot').classList.toggle('on', Boolean(d?.online));
  const source = d?.sources[d.sourceIndex];
  const text = d ? [d.room, d.standby ? t('待機') : castingTo(d) ? 'YouTube' : source?.name].filter(Boolean).join(' · ') : '';
  setText($('rail-text'), text);
  $('side-rail').title = text;
}
async function setSide(sidePanel, focus) {
  const saved = await api.saveSettings({ sidePanel }).catch(() => null);
  if (saved) state.settings = saved;
  renderSide();
  $(focus).focus();
}
$('side-close').onclick = () => setSide('closed', 'side-open');
$('side-open').onclick = () => setSide('open', 'side-close');

// 滑桿：拖曳期間以使用者的值為準；放開後保留片刻，等播放器回報新狀態。
function slider(input, { onInput, onCommit }) {
  let release;
  input.addEventListener('input', () => {
    clearTimeout(release);
    dragging.add(input.id);
    syncRange(input);
    onInput(Number(input.value));
  });
  input.addEventListener('change', async () => {
    await onCommit(Number(input.value));
    clearTimeout(release);
    release = setTimeout(() => { dragging.delete(input.id); renderPlayer(); }, 700);
  });
}
let lastVolumeSent = 0;
slider($('volume'), {
  onInput: (v) => {
    showLevel(current().volume, v);
    if (Date.now() - lastVolumeSent > 100) { lastVolumeSent = Date.now(); command('setVolume', v); }
  },
  onCommit: (v) => command('setVolume', v),
});
slider($('seek'), {
  onInput: (v) => { setText($('elapsed'), clock(v)); $('seek').setAttribute('aria-valuetext', clock(v)); },
  onCommit: (v) => command('seek', v),
});

/** 鍵盤的媒體鍵由主程序接收，效果和畫面上的按鈕相同，所以播放 YouTube 時也適用。 */
export function pressMediaKey(name) {
  const button = acts(name)[0];
  if (current() && !button.disabled) button.click();
}

document.addEventListener('keydown', (e) => {
  if (!current() || document.querySelector('dialog[open]') || $('menu').matches(':popover-open') || e.target.matches('input, textarea, select')) return;
  if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); $('toggle').click(); return; }
  if (!e.ctrlKey && !e.metaKey) return;
  const target = { ArrowRight: acts('next')[0], ArrowLeft: acts('previous')[0], ArrowUp: $('vol-up'), ArrowDown: $('vol-down') }[e.key];
  if (target) { e.preventDefault(); if (!target.disabled) target.click(); }
});
