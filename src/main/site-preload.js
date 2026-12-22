'use strict';
// 在 YouTube 網頁裡讀取正在播放的曲目，並執行底部播放鍵的指令。
// 只在 YouTube 的兩個網站執行；Google 的登入頁面完全不處理。
const { ipcRenderer } = require('electron');

// 上一首、下一首用網站自己的鍵盤快速鍵。
const KEYS = {
  'music.youtube.com': { next: { key: 'j', code: 'KeyJ', keyCode: 74 }, previous: { key: 'k', code: 'KeyK', keyCode: 75 } },
  'www.youtube.com': { next: { key: 'N', code: 'KeyN', keyCode: 78, shiftKey: true }, previous: { key: 'P', code: 'KeyP', keyCode: 80, shiftKey: true } },
}[location.hostname];

const video = () => document.querySelector('#movie_player video, #shorts-player video');

function read() {
  const v = video();
  const m = navigator.mediaSession.metadata;
  if (!v?.currentSrc || !m?.title) return null;
  return {
    title: m.title, artist: m.artist, album: m.album, art: m.artwork?.at(-1)?.src || '',
    status: v.paused || v.ended ? 'Paused' : v.readyState < 3 ? 'Buffering' : 'Playing',
    seconds: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : 0,
    volume: Math.round(v.volume * 100) / 100, quiet: v.muted, // 網站自己的音量，送到 LINN 的聲音也會跟著變小
  };
}

let last = '';
function report() {
  const now = read();
  const key = JSON.stringify(now && { ...now, seconds: Math.floor(now.seconds) });
  if (key === last) return;
  last = key;
  ipcRenderer.send('media', now);
}

const press = (key) => document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
const commands = {
  play: () => video()?.play().catch(() => {}),
  pause: () => video()?.pause(),
  seek: (seconds) => { const v = video(); if (v) v.currentTime = seconds; },
  next: () => press(KEYS.next),
  previous: () => press(KEYS.previous),
  volume: () => { const v = video(); if (v) { v.muted = false; v.volume = 1; } },
};

if (KEYS) {
  ipcRenderer.on('command', (_e, name, value) => { if (Object.hasOwn(commands, name)) commands[name](value); });
  for (const type of ['play', 'playing', 'pause', 'waiting', 'seeked', 'ended', 'volumechange']) document.addEventListener(type, report, true);
  setInterval(report, 500);
}
