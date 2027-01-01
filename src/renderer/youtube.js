// YouTube 頁：YouTube Music 與 YouTube 網站（見 site.js）、存在這台電腦的合輯，以及右側的播放控制。
import { $, el, iconButton, setIcon, setLabel, setText, showImage, confirm, fillRows, openMenu, row, run, tile, toast } from './ui.js';
import { t } from './i18n.js';
import { api, state, takeover } from './state.js';
import { onComputerPlay, pauseComputer } from './computer.js';
import { capturing, castingTo, explainCastError, onCast, startCast, stopCast } from './cast.js';
import { mode, renderSite, setMode, site, syncMute, toLinn, watchSite } from './site.js';
import { renderPlayer } from './player.js';

const IDLE_MS = 60000; // 暫停這麼久就停止傳送，把電腦喇叭還給使用者
const art = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;

let opened = null; // 正在看的合輯
let play = null; // 正在播放的內容：{ albumId, items, order, at, status, seconds, duration, time, failures }
let repeat = false;
let shuffle = false;
let idle;

const currentItem = () => play && play.items[play.order[play.at]];
const selected = () => state.devices.find((d) => d.udn === state.selected);
const album = () => state.albums.find((a) => a.id === opened);

// ---- 播放視窗 -------------------------------------------------------------

// 影片由瀏覽器視窗裡的官方播放器播放（見 core/playerpage.js），這裡只下指令與接收狀態。
const reading = new Map(); // 正在讀取的播放清單
const player = () => api.playerOpen();
const tell = (cmd, data = {}) => { api.playerSend({ cmd, ...data }).catch(() => {}); };

api.on('player', (m) => {
  if (m.type === 'list') { reading.get(m.list)?.(m.ids); reading.delete(m.list); return; }
  if (m.type === 'closed') for (const [list, done] of reading) { done([]); reading.delete(list); }
  if (!play) return;
  if (m.type === 'closed' || m.type === 'ready') { // 視窗被關掉或重新整理，影片要重新載入
    if (!play.loaded) return;
    Object.assign(play, { loaded: false, status: 'Paused', note: m.type === 'closed' ? t('播放視窗已關閉') : '' });
    render();
  } else if (m.id !== currentItem().id) return;
  else if (m.type === 'time') { // 真的在播了
    setTime(m);
    Object.assign(play, { failures: 0 });
    if (play.note && play.status === 'Playing') { play.note = ''; render(); }
  } else if (m.type === 'state') {
    if (m.state !== 3) setTime(m); // 跳轉後緩衝時回報的還是舊位置
    stateChanged(m.state);
  }
  else if (m.type === 'error') failed(m.code);
  else if (m.type === 'covered') { play.note = t('請把瀏覽器的播放視窗移到前面，影片才會開始'); render(); } else if (m.type === 'blocked') { Object.assign(play, { status: 'Paused', note: t('請在瀏覽器的播放視窗按一下播放') }); render(); }
});

function setTime({ seconds, duration }) {
  Object.assign(play, { seconds, duration, time: Date.now() });
}

function stateChanged(code) {
  if (code === 0) { step(1, true); return; }
  if (code === 1) {
    // 使用者直接按影片上的播放鍵時，聲音也要先接到 LINN。
    if (toLinn() && !state.cast?.connected) { tell('pause'); resume(); return; }
  }
  if (code === 3 && play.status === 'Paused') return; // 緩衝時按了暫停
  if (code === 1) pauseComputer();
  play.status = { 1: 'Playing', 2: 'Paused', 3: 'Buffering' }[code] || play.status;
  render();
}

/** 緩衝中的影片不會回報已暫停，所以直接更新畫面。 */
function pause() {
  tell('pause');
  if (play.status !== 'Waiting') play.status = 'Paused';
  render();
}

function failed(code) {
  const item = currentItem();
  const reason = [101, 150].includes(code) ? t('影片擁有者不允許在其他程式播放') : code === 100 ? t('影片已移除或設為私人') : t('YouTube 無法播放（代碼 {0}）', code);
  toast(t('無法播放「{0}」：{1}', item.title, reason), true);
  play.failures++;
  if (play.failures < play.items.length) step(1, true); else close();
}

// ---- 播放 -----------------------------------------------------------------

function makeOrder(count, first) {
  const rest = Array.from({ length: count }, (_x, i) => i).filter((i) => i !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [first, ...rest];
}
const setOrder = (first) => {
  play.order = shuffle ? makeOrder(play.items.length, first) : play.items.map((_x, i) => i);
  play.at = shuffle ? 0 : first;
};

/** 先接好 LINN 再開始播，前奏才不會漏掉。 */
async function connect() {
  play.note = '';
  if (!toLinn()) {
    if (state.cast && selected()?.local) await stopCast(); // 剛從 LINN 換成這台電腦
    return true;
  }
  Object.assign(play, { status: 'Waiting', note: castingTo(selected()) ? '' : t('正在連接 LINN…') });
  render();
  try {
    await startCast();
    if (play) play.note = '';
    return true;
  } catch (e) {
    if (play) Object.assign(play, { status: 'Paused', note: '' });
    render();
    if (!explainCastError(e)) toast(e.message, true);
    return false;
  }
}

/** from：視窗被關掉後重開時，從原本的位置接續。 */
async function load(from = 0) {
  const mine = play;
  site.pause(); // 網站和合輯不同時播
  Object.assign(play, { seconds: from, duration: from ? play.duration : 0, loaded: false, note: t('正在開啟播放視窗…') });
  const item = currentItem();
  try {
    play.status = 'Waiting';
    render();
    await player();
  } catch (e) {
    toast(e.message, true);
    if (play === mine) close();
    return;
  }
  if (play !== mine || !(await connect()) || play !== mine || currentItem() !== item) return;
  play.status = 'Buffering';
  play.loaded = true;
  tell('load', { id: item.id, seconds: from });
  render();
}

async function resume() {
  if (!play.loaded) { load(play.seconds); return; }
  const mine = play;
  if (await connect() && play === mine) { play.status = 'Buffering'; tell('play'); render(); }
}

function playAlbum(a, index = 0) {
  if (!a.items.length) return;
  play = { albumId: a.id, name: a.name, items: [...a.items], failures: 0 };
  setOrder(index);
  load();
}

function step(by, auto = false) {
  const to = play.at + by;
  if (play.order[to] !== undefined) play.at = to;
  else if (!repeat) { if (auto) close(); return; } // 整個合輯播完
  else if (by < 0) play.at = play.order.length - 1;
  else setOrder(shuffle ? Math.floor(Math.random() * play.items.length) : 0);
  load();
}

/** keep：網站要接著播，LINN 的連線留著用。 */
function close(keep = false) {
  play = null;
  tell('quit');
  if (state.cast && !keep) stopCast();
  render();
}

const toggle = () => { if (play.status === 'Playing' || play.status === 'Buffering') pause(); else if (play.status === 'Paused') resume(); };
const canStep = (by) => repeat || play.order[play.at + by] !== undefined;

onCast((what) => {
  if (what === 'ended') { if (play) pause(); else site.pause(); }
  syncMute();
  render();
});
watchSite(() => render(), (fresh) => { if (play) close(true); if (fresh && !toLinn()) pauseComputer(); });
// 電腦的喇叭一次只放一個：播放音樂庫時，YouTube 先暫停。聲音已經單獨送到 LINN 的網站不受影響。
onComputerPlay(() => {
  if (state.cast?.connected && capturing() !== 'pc') return;
  if (play) { if (play.status !== 'Paused') pause(); } else site.pause();
});

/** 播放器已經改放別的東西或進入待機，就不再傳送。 */
let onAir = false;
export function checkCast() {
  const d = state.cast?.connected && state.devices.find((x) => x.udn === state.cast.udn);
  if (!d) { onAir = false; return; }
  const radio = d.online && !d.standby && d.sources[d.sourceIndex]?.type === 'Radio';
  if (radio) onAir = true;
  else if (onAir && d.online) { onAir = false; stopCast(); }
}

// 正在把聲音送到選取的播放器時，播放畫面與播放鍵都對應到影片。
const now = () => (play
  ? { ...play, title: currentItem().title, artist: currentItem().author, album: `YouTube · ${play.name}`, art: art(currentItem().id) }
  : site.now);
const mine = (d) => now() && castingTo(d);
takeover.show = (d) => {
  if (!mine(d)) return d;
  const x = now();
  const can = play ? { canNext: canStep(1), canPrevious: canStep(-1), canRepeat: true, canShuffle: true, repeat, shuffle }
    : { canNext: true, canPrevious: true, canRepeat: false, canShuffle: false, repeat: false, shuffle: false };
  return {
    ...d,
    track: { title: x.title, artist: x.artist, album: x.album, art: x.art, streamTitle: '' },
    transport: { ...d.transport, state: x.status, live: x.status !== 'Paused', controllable: true, canPause: true, canSeek: x.duration > 0, ...can },
    time: { duration: x.duration, seconds: x.seconds, at: x.time },
  };
};
const siteControls = { togglePlay: site.toggle, next: site.next, previous: site.previous, seek: site.seek };
const albumControls = {
  togglePlay: toggle,
  next: () => step(1),
  previous: () => step(-1),
  seek: (seconds) => { tell('seek', { seconds }); setTime({ seconds, duration: play.duration }); },
  setRepeat: (on) => { repeat = on; render(); },
  setShuffle: (on) => { shuffle = on; setOrder(play.order[play.at]); render(); },
};
takeover.command = (name, args) => {
  const controls = play ? albumControls : siteControls;
  if (!controls[name] || !mine(state.devices.find((d) => d.udn === state.selected))) return false;
  controls[name](...args);
  return true;
};

// ---- 底部的影片列 ---------------------------------------------------------

/** 正在播放頁已經顯示影片與播放鍵時，底部只留狀態與「停止影片」。 */
function renderVideo() {
  clearTimeout(idle);
  const x = now();
  $('video').hidden = !x;
  if (!x) return;
  if (x.status === 'Paused' && !x.note && state.cast) idle = setTimeout(stopCast, IDLE_MS);
  const d = state.cast && state.devices.find((dev) => dev.udn === state.cast.udn);
  $('video').classList.toggle('compact', state.view === 'now' && mine(state.devices.find((dev) => dev.udn === state.selected)));
  setText($('video-title'), x.title);
  $('video-title').title = x.title;
  showImage($('video-art'), x.art);
  // 網站自己的音量也會影響送到 LINN 的聲音，太小聲時提醒並提供一鍵調回。
  const soft = !play && state.cast?.connected && (x.quiet || x.volume < 0.99);
  setText($('video-detail'), x.note || (soft ? (x.quiet ? t('網頁已靜音') : t('網頁音量 {0}%', Math.round(x.volume * 100)))
    : state.cast?.connected ? t('聲音送到「{0}」', d?.room || 'LINN') : toLinn() ? t('已暫停，尚未連接 LINN') : t('聲音從這台電腦播放')));
  $('video-detail').classList.toggle('warn', Boolean(soft && !x.note));
  $('video-detail').title = soft ? t('YouTube 網頁裡的音量也會影響送到 LINN 的聲音') : '';
  $('video-volume').hidden = !soft;
  const going = x.status === 'Playing' || x.status === 'Buffering';
  setIcon($('video-toggle'), going ? 'pause' : 'play');
  setLabel($('video-toggle'), going ? t('暫停') : t('播放'));
  $('video-toggle').disabled = play ? play.status === 'Waiting' : Boolean(x.note);
  $('video-next').disabled = Boolean(play) && !canStep(1);
  $('video-previous').disabled = Boolean(play) && !canStep(-1);
}
$('video-toggle').onclick = () => (play ? toggle() : site.toggle());
$('video-next').onclick = () => (play ? step(1) : site.next());
$('video-previous').onclick = () => (play ? step(-1) : site.previous());
$('video-close').onclick = () => (play ? close() : site.close());
$('video-volume').onclick = () => site.fullVolume();

// ---- 合輯 -----------------------------------------------------------------

const save = async (list) => {
  const saved = await run(api.saveAlbums(list));
  if (!saved) return false;
  state.albums = saved;
  renderYouTube();
  return true;
};
const change = (id, patch) => save(state.albums.map((a) => (a.id === id ? { ...a, ...patch } : a)));

/** 播放清單的內容由官方播放器讀出來。 */
async function readList(list) {
  await player();
  const ids = await new Promise((resolve) => { reading.set(list, resolve); tell('list', { list }); });
  if (!play && !reading.size) tell('quit'); // 只是為了讀清單才開的視窗
  if (!ids.length) throw new Error(t('讀不到這個播放清單，請確認它是公開或不公開，而且裡面有影片'));
  return ids;
}

/** 把貼上的網址變成影片清單；name 是播放清單的名稱，可當合輯名稱。 */
async function resolve(text) {
  const items = [];
  let skipped = 0;
  let name = '';
  for (const target of await api.youtubeParse(text)) {
    if (target.video) { items.push(await api.youtubeInfo(target)); continue; }
    const info = await api.youtubeInfo(target);
    const found = await api.youtubeVideos(await readList(target.list));
    name ||= info.title;
    items.push(...found.items);
    skipped += found.skipped;
  }
  return { items, skipped, name };
}

const detail = (a) => (a.items.length ? t('{0} 部影片', a.items.length) : t('還沒有影片'));

async function removeAlbum(a) {
  if (!await confirm(t('刪除合輯？'), t('會刪除「{0}」這個合輯。YouTube 上的影片不受影響。', a.name), t('刪除合輯'))) return;
  if (opened === a.id) opened = null;
  await save(state.albums.filter((x) => x.id !== a.id));
  $(state.albums.length ? 'youtube-title' : 'album-add').focus();
}

function editItems(a, fn) {
  const items = [...a.items];
  fn(items);
  return change(a.id, { items });
}

export function renderYouTube() {
  renderSite();
  renderVideo(); // 換頁時，底部的影片列要決定顯示完整或精簡
  if (state.view !== 'youtube') return;
  if (opened && !album()) opened = null;
  const a = album();
  const now = currentItem()?.id;
  $('albums-panel').hidden = mode() !== 'albums';
  $('youtube-bar').hidden = !a;
  $('album-add').hidden = Boolean(a) || mode() !== 'albums';
  $('album-items').hidden = !a;
  $('album-grid').hidden = Boolean(a);
  $('youtube-hint').hidden = a ? a.items.length > 0 : state.albums.length > 0;
  setText($('youtube-hint'), a ? t('這個合輯還沒有影片。把 YouTube 影片或播放清單的網址貼到上面。') : t('還沒有合輯。按「新增合輯」，再貼上 YouTube 影片或播放清單的網址。'));
  $('cast-to').value = toLinn() ? 'linn' : 'pc';
  const local = selected()?.local;
  $('cast-to').disabled = !state.castSupported || Boolean(local);
  $('cast-to').title = local ? t('目前選擇的播放器是這台電腦。要送到 LINN，請先從右上角換成 LINN 播放器。') : state.castSupported ? '' : t('目前只有 Windows 版能把電腦的聲音送到 LINN');
  setText($('album-name'), a?.name || '');
  setText($('album-count'), a ? detail(a) : '');
  $('album-play').disabled = !a?.items.length;
  if (!a) {
    fillRows($('album-grid'), state.albums.map((x) => {
      const node = tile({
        id: x.id, title: x.name, detail: detail(x), art: x.items[0] && art(x.items[0].id), fallback: 'video', label: t('開啟'),
        onclick: () => { opened = x.id; renderYouTube(); $('youtube-up').focus(); $('youtube-panel').scrollTop = 0; },
        play: x.items.length ? () => playAlbum(x) : undefined,
        more: () => [{ text: t('重新命名…'), icon: 'queue', onclick: () => editAlbum(x) }, { text: t('刪除合輯'), icon: 'close', onclick: () => removeAlbum(x) }],
      });
      node.classList.toggle('current', play?.albumId === x.id);
      return node;
    }));
    return;
  }
  fillRows($('album-rows'), a.items.map((item, i) => {
    const move = (to) => editItems(a, (items) => items.splice(to, 0, ...items.splice(i, 1)));
    const node = row({
      id: item.id, number: i + 1, title: item.title, detail: item.author, art: art(item.id), fallback: 'video', label: t('播放'), onclick: () => playAlbum(a, i),
      tools: [
        Object.assign(iconButton('up', t('上移'), () => move(i - 1), { action: 'up' }), { disabled: i === 0 }),
        Object.assign(iconButton('down', t('下移'), () => move(i + 1), { action: 'down' }), { disabled: i === a.items.length - 1 }),
        iconButton('close', t('從合輯移除「{0}」', item.title), async () => { await editItems(a, (items) => items.splice(i, 1)); ($('album-rows').children[Math.min(i, a.items.length - 2)]?.querySelector('[data-action="remove"]') || $('album-url')).focus(); }, { action: 'remove' }),
      ],
    });
    node.classList.toggle('current', play?.albumId === a.id && now === item.id);
    return node;
  }));
}

function back() {
  const from = opened;
  opened = null;
  renderYouTube();
  [...$('album-grid').children].find((x) => x.dataset.id === from)?.querySelector('.main').focus();
}
$('youtube-up').onclick = back;
$('view-youtube').addEventListener('keydown', (e) => {
  if (!opened || e.target.matches('input, textarea, select')) return;
  if (e.key === 'Backspace' || (e.altKey && ['ArrowUp', 'ArrowLeft'].includes(e.key))) { e.preventDefault(); back(); }
});
$('album-play').onclick = () => playAlbum(album());
$('album-more').onclick = () => openMenu($('album-more'), [
  { text: t('重新命名…'), icon: 'queue', onclick: () => editAlbum(album()) },
  { text: t('刪除合輯'), icon: 'close', onclick: () => removeAlbum(album()) },
]);

const showError = (input, output, text) => {
  setText(output, text);
  if (text) { input.setAttribute('aria-invalid', 'true'); input.focus(); } else input.removeAttribute('aria-invalid');
};
for (const [input, output] of [['album-url', 'album-url-error'], ['new-urls', 'new-error'], ['new-name', 'new-error']]) $(input).addEventListener('input', () => showError($(input), $(output), ''));

$('album-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = opened;
  const button = e.submitter || $('album-form').querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  showError($('album-url'), $('album-url-error'), '');
  setText($('album-url-status'), t('正在讀取…'));
  try {
    const { items, skipped } = await resolve($('album-url').value);
    const before = state.albums.find((a) => a.id === id);
    const fresh = items.filter((x) => !before.items.some((y) => y.id === x.id));
    if (await change(id, { items: [...before.items, ...fresh] })) {
      $('album-url').value = '';
      const added = state.albums.find((a) => a.id === id).items.length - before.items.length;
      setText($('album-url-status'), [added ? t('已加入 {0} 部影片', added) : t('這些影片已經在合輯裡'), skipped ? t('略過 {0} 部無法播放的影片', skipped) : ''].filter(Boolean).join(t('，')));
    } else setText($('album-url-status'), '');
  } catch (err) {
    setText($('album-url-status'), '');
    showError($('album-url'), $('album-url-error'), err.message);
  } finally {
    button.disabled = false;
  }
});

// ---- 新增與重新命名 -------------------------------------------------------

let editing = null;
function editAlbum(a = null) {
  editing = a;
  setText($('new-title'), a ? t('重新命名合輯') : t('新增合輯'));
  setText($('new-save'), a ? t('儲存') : t('建立合輯'));
  $('new-urls-row').hidden = Boolean(a);
  setText($('new-name-label'), a ? t('名稱') : t('名稱（匯入播放清單時可不填）'));
  $('new-name').value = a?.name || '';
  $('new-urls').value = '';
  showError($('new-name'), $('new-error'), '');
  showError($('new-urls'), $('new-error'), '');
  $('album-edit').showModal();
}
$('album-add').onclick = () => editAlbum();
$('new-cancel').onclick = () => $('album-edit').close();
$('new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('new-save').disabled) return;
  const target = editing;
  let name = $('new-name').value.trim();
  const text = $('new-urls').value.trim();
  if (!name && (target || !text)) { showError($('new-name'), $('new-error'), t('請輸入合輯名稱')); return; }
  if (target) { if (await change(target.id, { name })) $('album-edit').close(); return; }
  $('new-save').disabled = true;
  setText($('new-save'), text ? t('正在讀取…') : t('建立合輯'));
  try {
    const found = text ? await resolve(text) : { items: [], skipped: 0, name: '' };
    if (!$('album-edit').open) return; // 讀取時按了取消
    name ||= found.name;
    if (!name) { showError($('new-name'), $('new-error'), t('請輸入合輯名稱')); return; }
    const saved = await api.saveAlbums([...state.albums, { name, items: found.items }]);
    state.albums = saved;
    opened = saved.at(-1).id;
    $('album-edit').close();
    renderYouTube();
    $('album-url').focus();
    if (found.skipped) toast(t('略過 {0} 部無法播放的影片', found.skipped));
  } catch (err) {
    showError($('new-urls'), $('new-error'), err.message);
  } finally {
    $('new-save').disabled = false;
    setText($('new-save'), t('建立合輯'));
  }
});

// ---- 聲音要送到哪裡 -------------------------------------------------------

const again = () => { if (play) resume(); else if (site.now) site.resume(); };
async function setCastTo(castTo) {
  const going = play ? ['Playing', 'Buffering'].includes(play.status) : site.going;
  const saved = await run(api.saveSettings({ castTo }));
  if (!saved) return;
  state.settings = saved;
  if (castTo === 'pc' && state.cast) {
    await stopCast();
    if (going) again();
  } else if (castTo === 'linn' && going) { if (play) tell('pause'); again(); }
  syncMute();
  render();
}
$('cast-to').onchange = () => setCastTo($('cast-to').value);
$('cast-help-close').onclick = () => $('cast-help').close();
$('cast-help-retry').onclick = () => { $('cast-help').close(); again(); };
$('cast-help-pc').onclick = async () => { $('cast-help').close(); await setCastTo('pc'); again(); };
for (const b of $('youtube-tabs').children) b.onclick = async () => { await setMode(b.dataset.key); renderYouTube(); };

export function render() {
  syncMute(); // 聲音的來源可能剛換過
  renderYouTube();
  renderPlayer();
}
