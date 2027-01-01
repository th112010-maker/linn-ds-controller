'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const METHODS = ['state', 'lists', 'command', 'select', 'browse', 'search', 'categories', 'peek', 'enqueue', 'scan', 'cancelScan', 'addManual', 'forget', 'saveSettings', 'reload',
  'saveSchedule', 'enableSchedule', 'removeSchedule', 'runSchedule', 'saveSkipDates', 'setAutoStart',
  'playerOpen', 'playerSend', 'castStart', 'castStop', 'saveAlbums', 'youtubeParse', 'youtubeInfo', 'youtubeVideos',
  'siteShow', 'siteAct', 'siteClear', 'captureFrom', 'updateCheck', 'updateDownload', 'updateInstall', 'updateOpen',
  'mediaKeysReady', 'queueList', 'queueSave', 'queueLoad', 'queueRename', 'queueRemove', 'computerReport'];
const EVENTS = ['devices', 'servers', 'scan', 'schedules', 'cast', 'player', 'site', 'update', 'media-key', 'computer'];

const api = Object.fromEntries(METHODS.map((name) => [name, async (...args) => {
  const r = await ipcRenderer.invoke(name, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}]));
api.on = (event, callback) => {
  if (EVENTS.includes(event)) ipcRenderer.on(event, (_e, data) => callback(data));
};

api.castData = (chunk) => ipcRenderer.send('cast-data', chunk); // 每秒 50 次，不等回覆
api.i18n = ipcRenderer.sendSync('language');

contextBridge.exposeInMainWorld('linn', api);
