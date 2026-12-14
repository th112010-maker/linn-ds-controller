// 在瀏覽器裡播放的 YouTube 官方播放器。從控制器接收指令，並回報播放狀態。
const VARS = { playsinline: 1, rel: 0, origin: location.origin };
const note = document.getElementById('note');
let texts = {};
let player = null;
let wanted = null;
let over = false;

/** 依序回報；連線偶爾會卡住，所以沒有回應就重送，控制器會依編號略過重複的。 */
let count = 0;
let busy = 0;
let queue = Promise.resolve();
function say(type, data = {}) {
  const body = JSON.stringify({ n: ++count, type, ...data });
  busy++;
  queue = queue.then(async () => {
    for (let i = 0; i < 4 && !over; i++) {
      try { await fetch('report', { method: 'POST', body, signal: AbortSignal.timeout(2500) }); break; } catch { /* 再試一次 */ }
    }
    busy--;
  });
}
const progress = () => ({ id: wanted, seconds: player.getCurrentTime() || 0, duration: player.getDuration() || 0 });
const tell = (text, warn = false) => { note.textContent = text; note.classList.toggle('warn', warn); };

/** 視窗一開始就被蓋住或縮小時，瀏覽器要等到看得見才載入影片。 */
let waiting;
function watch(id) {
  clearTimeout(waiting);
  waiting = setTimeout(() => { if (document.hidden && wanted === id && player?.getPlayerState?.() !== 1) { tell(texts.blocked, true); say('covered', { id }); } }, 6000);
}

function load(id, seconds = 0) {
  wanted = id;
  watch(id);
  if (player?.ready) { player.loadVideoById({ videoId: id, startSeconds: seconds }); return; }
  if (player) return; // 準備好之後會載入 wanted
  player = new YT.Player('player', {
    width: '100%', height: '100%', playerVars: VARS,
    events: {
      onReady: () => { player.ready = true; player.unMute(); player.setVolume(100); if (wanted) player.loadVideoById({ videoId: wanted, startSeconds: seconds }); },
      onStateChange: (e) => { if (e.data === 1) { clearTimeout(waiting); tell(texts.keep); } say('state', { state: e.data, ...progress() }); },
      onError: (e) => say('error', { code: e.data, id: wanted }),
      onAutoplayBlocked: () => { tell(texts.blocked, true); say('blocked', { id: wanted }); },
    },
  });
}

/** 用一個暫時的播放器讀出播放清單裡有哪些影片，不播放。 */
function readList(list) {
  const box = document.createElement('div');
  box.className = 'import';
  document.body.append(box);
  const slot = box.appendChild(document.createElement('div'));
  let reader;
  const done = (ids) => { clearTimeout(timer); clearInterval(poll); try { reader.destroy(); } catch { /* 還沒建立完成 */ } box.remove(); say('list', { list, ids }); };
  const timer = setTimeout(() => done([]), 15000);
  const poll = setInterval(() => { const ids = reader?.getPlaylist?.(); if (ids?.length) done(ids); }, 300);
  reader = new YT.Player(slot, { width: '320', height: '200', playerVars: VARS, events: { onReady: () => reader.cuePlaylist({ listType: 'playlist', list }) } });
}

/** 結束後自己關閉；瀏覽器不允許時留下說明。 */
function quit() {
  over = true;
  source.close();
  if (player?.ready) player.stopVideo();
  tell(texts.bye || '');
  window.close();
}

const commands = {
  hello: (m) => {
    texts = m.texts;
    document.title = `YouTube · ${texts.title}`;
    tell(texts.keep);
    if (window.YT?.Player) say('ready');
  },
  load: (m) => load(m.id, m.seconds),
  play: () => player?.ready && player.playVideo(),
  pause: () => player?.ready && player.pauseVideo(),
  seek: (m) => player?.ready && player.seekTo(m.seconds, true),
  list: (m) => readList(m.list),
  quit,
};

const source = new EventSource('events');
setTimeout(() => { if (!texts.title && !over) location.reload(); }, 6000); // 連線卡住就重來
let failures = 0;
source.onopen = () => { failures = 0; };
source.onmessage = (e) => { const m = JSON.parse(e.data); if (Object.hasOwn(commands, m.cmd)) commands[m.cmd](m); };
// 控制器關掉了就跟著停止，不會留下沒人管的聲音。
source.onerror = () => { if (!over && (source.readyState === EventSource.CLOSED || ++failures >= 2)) quit(); };

window.onYouTubeIframeAPIReady = () => { if (texts.title) say('ready'); };
const api = document.createElement('script');
api.src = 'https://www.youtube.com/iframe_api';
api.onerror = () => say('offline');
document.head.append(api);
setInterval(() => { if (!busy && player?.ready && player.getPlayerState() === 1) say('time', progress()); }, 1000);
if (matchMedia('(display-mode: standalone), (display-mode: minimal-ui)').matches) resizeTo(560, 420);
