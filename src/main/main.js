'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const electron = require('electron');
const { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeTheme, Notification, powerSaveBlocker, screen, session, shell, Tray } = electron;
const { ComputerDevice } = require('../core/computer');
const { Controller } = require('../core/controller');
const { PlayerPage } = require('../core/playerpage');
const { SavedQueues } = require('../core/queues');
const { Scheduler } = require('../core/scheduler');
const { Settings } = require('../core/settings');
const youtube = require('../core/youtube');
const { Sites } = require('./site');
const { Updater } = require('../core/updater');
const { setLanguage, getLanguage, resolveLanguage, strings, t, fail } = require('../core/i18n');

const PAGE = path.join(__dirname, '../renderer/index.html');
const PAGE_URL = pathToFileURL(PAGE).href;

let win;
let controller;
let computer; // 「這台電腦」：用電腦的喇叭播放
let settings;
let scheduler;
let queues;
let tray;
let blocker;
let backgroundNoticeShown = false;

/** 合併短時間內的多次更新，避免介面被每秒數十次的狀態變動洗版。 */
function throttle(fn, ms) {
  let timer;
  return () => { timer ??= setTimeout(() => { timer = undefined; fn(); }, ms); };
}

const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };

const TITLE_BAR = 52; // 與 style.css 的 --bar 相同
// 視窗按鈕區（最小化、最大化、關閉）的顏色：和 metal.css 桌面版標題列的黑色機身／銀色機身相同。
const overlay = () => ({ color: nativeTheme.shouldUseDarkColors ? '#191a1d' : '#d9dbde', symbolColor: nativeTheme.shouldUseDarkColors ? '#eef0f2' : '#17191c', height: TITLE_BAR - 1 });

function createWindow() {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1480, area.width),
    height: Math.min(900, area.height),
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: t('LINN DS 控制器'),
    backgroundColor: overlay().color,
    // 標題列由介面自己畫，視窗按鈕仍由系統提供。
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 19 } } : { titleBarOverlay: overlay() }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      enableBlinkFeatures: 'LangAttributeAwareFormControlUI' },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; syncMediaKeys(); computer.detach(); endPlayback(); });
  win.on('focus', syncMediaKeys); // 先前被其他程式占用的話，再試一次
  syncMediaKeys();
  win.webContents.on('render-process-gone', () => { computer.detach(); endPlayback(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('context-menu', (_e, params) => showEditMenu(params));
  sites.attach(win);
  win.loadFile(PAGE);
}

// ---- 鍵盤媒體鍵 ------------------------------------------------------------

const MEDIA_KEYS = { MediaPlayPause: 'toggle', MediaNextTrack: 'next', MediaPreviousTrack: 'previous' };

/** 媒體鍵同時只能給一個程式用，所以只在視窗開著時占用；只剩排程在背景執行時就還給其他程式。 */
function syncMediaKeys() {
  const on = Boolean(win) && settings.get('mediaKeys');
  for (const [key, act] of Object.entries(MEDIA_KEYS)) {
    if (!on) globalShortcut.unregister(key);
    else if (!globalShortcut.isRegistered(key)) globalShortcut.register(key, () => send('media-key', act));
  }
}
const mediaKeysReady = () => Object.keys(MEDIA_KEYS).every((key) => globalShortcut.isRegistered(key));

/** 輸入欄位的右鍵選單；Electron 本身沒有提供。 */
function showEditMenu({ isEditable, editFlags, menuSourceType, x, y }) {
  if (!isEditable) return;
  Menu.buildFromTemplate([
    { role: 'cut', label: t('剪下'), enabled: editFlags.canCut },
    { role: 'copy', label: t('複製'), enabled: editFlags.canCopy },
    { role: 'paste', label: t('貼上'), enabled: editFlags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: t('全選'), enabled: editFlags.canSelectAll },
  ]).popup({ window: win, ...(menuSourceType === 'keyboard' ? { x, y } : {}) });
}

// ---- 更新 ------------------------------------------------------------------

let updater;
const DAY = 24 * 60 * 60 * 1000;
/** 開發版沒有安裝檔可換，只能到 GitHub 下載。 */
const updateState = () => ({ ...updater.state, canInstall: app.isPackaged && Boolean(updater.state.installable) });

function setUpUpdates() {
  updater = new Updater({ version: app.getVersion(), dir: path.join(app.getPath('temp'), 'linn-ds-controller-update') });
  updater.on('change', () => send('update', updateState()));
  // 啟動後稍等一下再查，不和尋找播放器搶時間；之後每天一次（有排程時程式會一直開著）。
  const auto = () => { if (app.isPackaged && settings.get('autoUpdate')) updater.check(); };
  setTimeout(auto, 15000);
  setInterval(auto, DAY);
}

/** 程式結束後才執行安裝檔：安靜安裝到原本的位置，完成後再開啟程式。設定與排程存在使用者資料夾，不受影響。 */
function installUpdate() {
  if (!app.isPackaged) throw fail('開發版不能自動更新');
  if (updater.state.status !== 'ready' || !updater.file) throw fail('新版本還沒下載完成');
  const file = updater.file;
  app.once('quit', () => spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref());
  app.quit();
}

// ---- YouTube 播放器與電腦的聲音 --------------------------------------------

let playerPage;
const sites = new Sites({ electron, send, onMenu: (params) => showEditMenu(params) });
let captureFrom = 'pc'; // 要擷取的聲音：pc 整台電腦；music、video 只有那個網站
/** 介面關閉或重新載入時，影片與傳送都一起結束。 */
const endPlayback = () => { sites.destroy(); playerPage?.send({ cmd: 'quit' }); return controller.caster.stop(); };

// 這些瀏覽器能用 --app 開成沒有分頁列的小視窗；其他的就開一般分頁。
const APP_WINDOW = /^(msedge|chrome|brave|vivaldi)\.exe$/i;

/** 用預設瀏覽器開啟播放視窗，沿用使用者自己的瀏覽器設定與登入狀態。 */
async function openPlayer(url) {
  const custom = process.env.LINN_DS_BROWSER; // 指定其他瀏覽器，也供測試使用：["執行檔", "參數"…]
  if (custom) { const [exe, ...args] = JSON.parse(custom); spawn(exe, [...args, `--app=${url}`], { detached: true, stdio: 'ignore' }).unref(); return; }
  if (process.platform === 'win32') {
    const browser = await app.getApplicationInfoForProtocol('https://').then((x) => x.path, () => '');
    if (APP_WINDOW.test(path.basename(browser))) {
      const started = await new Promise((resolve) => {
        const p = spawn(browser, [`--app=${url}`, '--window-size=560,420'], { detached: true, stdio: 'ignore' });
        p.once('spawn', () => { p.unref(); resolve(true); });
        p.once('error', () => resolve(false));
      });
      if (started) return;
    }
  }
  await shell.openExternal(url);
}

/** 聲音由介面播放，所以視窗關閉就會停下；切換語言時介面重新載入，會從原本的位置接續。 */
function setUpComputer() {
  computer = new ComputerDevice({ volume: settings.get('computerVolume') });
  controller.devices.set(computer.udn, computer);
  computer.on('change', () => controller.emit('devices'));
  computer.on('engine', (message) => send('computer', message));
  computer.on('problem', (text) => send('computer', { cmd: 'problem', text }));
  computer.on('volume', throttle(() => settings.update({ computerVolume: computer.volume }), 1000));
}

function setUpMedia() {
  const { defaultSession } = session;
  // 只有控制器自己的頁面能擷取聲音；影像用自己的視窗充數，介面拿到後立刻關掉，不會碰到螢幕內容。
  // 擷取網站時只有它的聲音，通知音等不會混進來，電腦喇叭也不必靜音。
  defaultSession.setDisplayMediaRequestHandler((request, done) => {
    if (request.frame?.url.split(/[?#]/)[0] !== PAGE_URL) { done({}); return; }
    const audio = captureFrom === 'pc' ? 'loopbackWithMute' : sites.frame(captureFrom);
    done(audio ? { video: request.frame, audio } : {}); // 網站已經關掉就不擷取，也不改抓整台電腦
  });
  defaultSession.setPermissionRequestHandler((_contents, permission, done, details) => {
    done(['display-capture', 'media'].includes(permission) && details.requestingUrl?.split(/[?#]/)[0] === PAGE_URL);
  });
}

// ---- 背景執行 -------------------------------------------------------------

// 登入時自動啟動只支援安裝後的 Windows 與 macOS 版本。
const AUTO_START = { args: ['--hidden'] };
const canAutoStart = app.isPackaged && ['win32', 'darwin'].includes(process.platform);
const startedHidden = () => process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);

const scheduleState = () => ({
  ...scheduler.list(), keepAwake: settings.get('keepAwake'), autoStart: canAutoStart ? app.getLoginItemSettings(AUTO_START).openAtLogin : null,
});

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', createWindow);
  n.show();
}

function labelTray() {
  tray.setToolTip(t('LINN DS 控制器：排程執行中'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('開啟 LINN DS 控制器'), click: createWindow },
    { type: 'separator' },
    { label: t('結束（排程會停止執行）'), click: () => app.quit() },
  ]));
}

function applyLanguage() {
  setLanguage(resolveLanguage(settings.get('language'), app.getPreferredSystemLanguages()));
  if (tray) labelTray();
}

/** 有啟用的排程時，在系統匣顯示圖示並避免電腦自動睡眠；沒有時全部收回。 */
function syncBackground() {
  const active = scheduler.active;
  if (active && !tray) {
    tray = new Tray(path.join(__dirname, process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
    labelTray();
    tray.on('click', () => { if (process.platform !== 'darwin') createWindow(); });
  } else if (!active && tray) {
    tray.destroy();
    tray = null;
  }
  const awake = active && settings.get('keepAwake');
  if (awake && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!awake && blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
}

const handlers = {
  state: () => ({
    devices: controller.deviceList(), servers: controller.serverList(), scan: controller.scanState,
    settings: settings.public(), schedules: scheduleState(), version: app.getVersion(), language: getLanguage(),
    albums: settings.get('albums'), cast: controller.caster.state, castSupported: process.platform === 'win32', update: updateState(),
  }),
  lists: (udn) => controller.device(udn).lists(),
  command: async (udn, name, args) => { const r = await controller.command(udn, name, args); return r ?? null; },
  select: (udn) => { controller.focus(udn); settings.update({ selected: udn }); },
  browse: (udn, id, start) => controller.server(udn).browse(id, start),
  categories: (udn) => controller.server(udn).categories(),
  peek: (udn, id) => controller.server(udn).peek(id),
  search: (udn, text, start) => controller.server(udn).search(text, start),
  enqueue: (device, server, items, mode) => controller.enqueue(device, server, items, mode),
  queueList: () => queues.list(),
  queueSave: async (udn, name, id) => queues.save(name, await controller.queueTracks(udn), id),
  queueLoad: (udn, id, mode) => controller.restoreQueue(udn, queues.tracks(id), mode),
  queueRename: (id, name) => queues.rename(id, name),
  queueRemove: (id) => queues.remove(id),
  computerReport: (message) => computer.report(message),
  mediaKeysReady,
  reload: async () => { await endPlayback(); win?.webContents.reload(); }, // 頁面自己不能換頁（見 will-navigate）
  playerOpen: () => playerPage.ensure(),
  playerSend: (message) => playerPage.send(message),
  // 錯誤代碼傳不到介面，所以「連不上」用回傳值表示，介面才能說明怎麼處理。
  castStart: async (udn) => {
    try { await controller.castStart(udn); return {}; } catch (e) {
      if (e.code === 'CAST_BLOCKED') return { blocked: e.message };
      throw e;
    }
  },
  castStop: () => controller.caster.stop(),
  updateCheck: () => updater.check().then(updateState),
  updateDownload: () => updater.download().then(updateState),
  updateInstall: () => installUpdate(),
  updateOpen: () => { const page = updater.state.page; if (page) shell.openExternal(page); },
  captureFrom: (name) => { captureFrom = ['music', 'video'].includes(name) ? name : 'pc'; },
  siteShow: (name, rect) => sites.show(name, rect),
  siteAct: (name, action, value) => sites.act(name, action, value),
  siteClear: () => sites.clear(),
  saveAlbums: (list) => { settings.update({ albums: list }); return settings.get('albums'); },
  youtubeParse: (text) => youtube.parseMany(text),
  youtubeInfo: (target) => youtube.lookup(target),
  youtubeVideos: (ids) => youtube.lookupMany(ids),
  scan: () => { controller.scan().catch((e) => console.error(e.message)); },
  cancelScan: () => controller.cancelScan(),
  addManual: (text) => controller.addManual(text),
  forget: (udn) => controller.forget(udn),
  saveSchedule: (schedule) => scheduler.save(schedule),
  enableSchedule: (id, enabled) => scheduler.setEnabled(id, enabled),
  removeSchedule: (id) => scheduler.remove(id),
  runSchedule: (id) => scheduler.runNow(id),
  saveSkipDates: (list) => scheduler.saveSkip(list),
  setAutoStart: (on) => {
    if (!canAutoStart) throw fail('這個版本不支援登入時自動啟動');
    app.setLoginItemSettings({ openAtLogin: Boolean(on), ...AUTO_START });
    send('schedules', scheduleState());
  },
  saveSettings: (patch) => {
    const saved = settings.update(patch);
    nativeTheme.themeSource = saved.theme;
    applyLanguage();
    syncMediaKeys();
    syncBackground();
    send('schedules', scheduleState());
    send('devices', controller.deviceList());
    return saved;
  },
};

const trusted = (event) => event.senderFrame?.url.split(/[?#]/)[0] === PAGE_URL;

function registerIpc() {
  // 介面載入時就要知道語言，才不會先閃過另一種文字，所以這一項是同步的。
  ipcMain.on('language', (event) => { event.returnValue = trusted(event) ? { language: getLanguage(), strings: strings() } : null; });
  ipcMain.on('cast-data', (event, chunk) => { if (trusted(event)) controller.caster.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)); });
  for (const [name, fn] of Object.entries(handlers)) {
    ipcMain.handle(name, async (event, ...args) => {
      if (!trusted(event)) return { ok: false, error: t('不允許的來源') };
      try {
        return { ok: true, value: await fn(...args) };
      } catch (e) {
        return { ok: false, error: friendly(e) };
      }
    });
  }
}

function friendly(e) {
  const text = {
    ECONNREFUSED: '裝置拒絕連線', ECONNRESET: '與裝置的連線中斷', EHOSTUNREACH: '無法連到裝置，請檢查網路或路由設定',
    ENETUNREACH: '無法連到該網段，請檢查路由設定', ENOTFOUND: '找不到這個主機名稱',
  }[e.code];
  return text ? t(text) : e.message;
}

function buildMenu() {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null);
  return Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (scheduler) createWindow(); });
  app.setAppUserModelId('local.linn-ds-controller'); // Windows 通知需要
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
  queues = new SavedQueues(path.join(app.getPath('userData'), 'queues'));
  applyLanguage();
  // 日期欄位的提示字由 Chromium 提供，只能在啟動時決定語言；其他文字都能隨時切換。
  app.commandLine.appendSwitch('lang', getLanguage() === 'en' ? 'en-GB' : 'zh-TW');

  nativeTheme.on('updated', () => { if (win && process.platform !== 'darwin') win.setTitleBarOverlay(overlay()); });

  app.whenReady().then(async () => {
    nativeTheme.themeSource = settings.get('theme');
    controller = new Controller(settings, { log: (m) => { if (!app.isPackaged) console.log(m); } });
    setUpComputer();
    controller.on('devices', throttle(() => send('devices', controller.deviceList()), 80));
    controller.on('servers', throttle(() => send('servers', controller.serverList()), 80));
    controller.on('scan', throttle(() => send('scan', controller.scanState), 80));
    scheduler = new Scheduler(controller, settings, { log: (m) => { if (!app.isPackaged) console.log(m); } });
    scheduler.on('change', () => { syncBackground(); send('schedules', scheduleState()); });
    scheduler.on('failed', ({ name, text }) => notify(t('排程「{0}」', name), text));
    controller.on('cast', (cast) => send('cast', cast));
    playerPage = new PlayerPage({ open: openPlayer, log: (m) => { if (!app.isPackaged) console.log(m); } });
    playerPage.on('message', (m) => send('player', m));
    setUpMedia();
    setUpUpdates();
    registerIpc();
    buildMenu();
    syncBackground();
    // 登入時自動啟動且有排程要執行，就不打擾使用者，只留在系統匣。
    if (!startedHidden() || !scheduler.active) createWindow();
    await controller.start();
    scheduler.start();
  });

  app.on('activate', () => { if (!win && scheduler) createWindow(); });
  let stopping = false;
  app.on('window-all-closed', () => {
    if (stopping) {
      app.quit(); // 已經在結束了，不能因為有排程就留在背景
    } else if (scheduler?.active) {
      if (!backgroundNoticeShown) notify(t('排程仍在背景執行'), t('要完全結束程式，請在系統匣的圖示按右鍵選「結束」。'));
      backgroundNoticeShown = true;
    } else if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  // 結束前取消事件訂閱，釋放裝置端的資源；最多等 2 秒，正在傳送電腦的聲音時多等一下，讓播放器回到原本的音源。
  app.on('before-quit', (e) => {
    if (stopping || !controller) return;
    stopping = true;
    e.preventDefault();
    scheduler?.stop();
    playerPage?.stop();
    Promise.race([controller.stop(), new Promise((r) => setTimeout(r, controller.caster.state ? 5000 : 2000))]).catch(() => {}).finally(() => app.quit());
  });
}
