// 「這台電腦」的聲音：依主程序的指令播放（佇列與播放順序見 core/computer.js），並回報狀態。
import { toast } from './ui.js';
import { api, state } from './state.js';

const REPORT_MS = 5000; // 播放中多久回報一次位置；中間的秒數由畫面自己推算
const listeners = [];
/** 這台電腦開始播放音樂庫的曲目時。 */
export const onComputerPlay = (fn) => { listeners.push(fn); };
/** YouTube 要用電腦的喇叭時，先暫停音樂庫的曲目。 */
export const pauseComputer = () => {
  const d = state.devices.find((x) => x.local);
  if (d?.transport.live) api.command(d.udn, 'pause').catch(() => {});
};

function setUp() {
  const audio = new Audio();
  let seq = 0; // 第幾次載入；主程序用來分辨是不是上一首的回報
  let reported = 0;
  const report = (type) => {
    reported = Date.now();
    api.computerReport({ type, seq, seconds: audio.currentTime, duration: audio.duration }).catch(() => {});
  };
  const start = () => {
    for (const fn of listeners) fn();
    audio.play().catch(() => {}); // 不能播放時另有 error 事件；被暫停或換曲打斷不算錯誤
  };

  audio.onplaying = () => report('playing');
  audio.onpause = () => { if (!audio.ended) report('paused'); };
  audio.onwaiting = () => report('waiting');
  audio.onended = () => report('ended');
  audio.onerror = () => report('error');
  audio.ondurationchange = () => { if (audio.duration > 0) report('time'); };
  audio.onseeked = () => report('time');
  audio.ontimeupdate = () => { if (!audio.paused && Date.now() - reported >= REPORT_MS) report('time'); };

  const act = {
    load(m) {
      audio.src = m.uri;
      audio.currentTime = m.seconds;
      describe(m);
      if (m.play) start();
    },
    play: start,
    pause() { audio.pause(); },
    stop() {
      audio.removeAttribute('src');
      audio.load();
      navigator.mediaSession.metadata = null;
    },
    seek(m) { audio.currentTime = m.seconds; },
    volume(m) {
      audio.volume = (m.volume / 100) ** 2; // 平方後，拉桿的每一格聽起來比較平均
      audio.muted = m.mute;
    },
  };
  api.on('computer', (m) => {
    if (m.cmd === 'problem') { toast(m.text, true); return; }
    seq = m.seq;
    act[m.cmd]?.(m);
  });

  // 系統的媒體控制面板顯示曲名。開啟「用媒體鍵控制」時媒體鍵由主程序接收，Electron 會停用面板的按鈕；關閉時由面板換曲。
  function describe({ title, artist, album, art }) {
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album, artwork: URL.canParse(art) ? [{ src: art }] : [] });
  }
  navigator.mediaSession.setActionHandler('nexttrack', () => report('next'));
  navigator.mediaSession.setActionHandler('previoustrack', () => report('previous'));
  report('ready');
}

if (api.computerReport) setUp(); // Android 版用手機自己的播放器，不需要這個
