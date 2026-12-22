'use strict';
// 控制器裡的 YouTube Music 與 YouTube：直接載入官方網站，使用者在網站上登入自己的帳號。
// 網站放在獨立的沙箱，碰不到控制器；不改瀏覽器身分，也不改網站內容與廣告。
const path = require('node:path');

const HOME = { music: 'https://music.youtube.com/', video: 'https://www.youtube.com/' };
const PARTITION = 'persist:youtube'; // 兩個網站共用登入狀態，與控制器本身分開
const COMFORTABLE = 1060; // 網站排版需要的寬度；放不下時縮小顯示，不要出現橫向捲軸
const ALLOWED = ['fullscreen', 'clipboard-sanitized-write'];
const YOUTUBE = /^(www|music|m|consent|accounts)\.youtube\.com$/;
const GOOGLE = /^(accounts|consent|myaccount)\.google\.(com|[a-z]{2}|com?\.[a-z]{2})$/;

// 網站用深色外觀時沒有宣告 color-scheme，Chromium 就把整頁的捲軸畫成白色。只補這一項，不動網站的版面。
const DARK = { 'music.youtube.com': 'html { color-scheme: dark; }', 'www.youtube.com': 'html[dark] { color-scheme: dark; }' };

const parse = (url) => { try { return new URL(url); } catch { return null; } };

/** 只有 YouTube 與 Google 的登入頁留在程式裡，其他連結交給使用者的瀏覽器。 */
function isInside(url) {
  const u = parse(url);
  return Boolean(u && u.protocol === 'https:' && (YOUTUBE.test(u.hostname) || GOOGLE.test(u.hostname)));
}

/** 網頁傳來的內容一律轉成預期的型別。 */
function readMedia(m) {
  if (!m || typeof m !== 'object') return null;
  const text = (v) => String(v ?? '').slice(0, 300);
  const number = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    title: text(m.title), artist: text(m.artist), album: text(m.album), art: parse(m.art)?.protocol === 'https:' ? m.art : '',
    status: ['Playing', 'Buffering'].includes(m.status) ? m.status : 'Paused', seconds: number(m.seconds), duration: number(m.duration),
    volume: Number.isFinite(m.volume) ? Math.min(1, Math.max(0, m.volume)) : 1, quiet: m.quiet === true,
  };
}

class Sites {
  /** @param electron Electron 的模組 @param send 把狀態送給介面 @param onMenu 輸入欄位的右鍵選單 */
  constructor({ electron, send, onMenu }) {
    Object.assign(this, { electron, send, onMenu });
    this.views = new Map();
    this.shown = '';
  }

  attach(win) {
    this.win = win;
    win.on('closed', () => this.destroy());
  }

  #outside(url) { if (parse(url)?.protocol === 'https:') this.electron.shell.openExternal(url); }

  #session() {
    if (this.session) return this.session;
    this.session = this.electron.session.fromPartition(PARTITION);
    this.session.setPermissionRequestHandler((_c, permission, done) => done(ALLOWED.includes(permission)));
    this.session.setPermissionCheckHandler((_c, permission) => ALLOWED.includes(permission));
    this.session.on('will-download', (e) => e.preventDefault());
    return this.session;
  }

  #create(name) {
    this.#session();
    const view = new this.electron.WebContentsView({ webPreferences: {
      partition: PARTITION, preload: path.join(__dirname, 'site-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required', // 底部的播放鍵也要能開始播放
      backgroundThrottling: false, // 切到其他頁面時繼續播
    } });
    this.views.set(name, view);
    view.setBackgroundColor('#0f0f0f');
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    const c = view.webContents;
    const tell = (type, data = {}) => { if (this.views.get(name) === view) this.send('site', { name, type, ...data }); };
    c.setAudioMuted(true); // 確定聲音要去哪裡之後才由介面打開
    const stay = (e) => { if (e.isMainFrame !== false && !isInside(e.url)) { e.preventDefault(); this.#outside(e.url); } };
    c.on('will-navigate', stay);
    c.on('will-redirect', stay);
    c.setWindowOpenHandler(({ url }) => { if (isInside(url)) c.loadURL(url).catch(() => {}); else this.#outside(url); return { action: 'deny' }; });
    const address = () => tell('address', { url: c.getURL(), back: c.navigationHistory.canGoBack(), forward: c.navigationHistory.canGoForward() });
    c.on('did-navigate', () => { tell('media', { media: null }); address(); this.#place(); }); // 縮放是各網域分開記的
    c.on('dom-ready', () => { const css = DARK[parse(c.getURL())?.hostname]; if (css) c.insertCSS(css, { cssOrigin: 'user' }).catch(() => {}); });
    c.on('did-navigate-in-page', (_e, _url, main) => { if (main) address(); });
    c.on('did-fail-load', (_e, code, _text, _url, main) => { if (main && code !== -3) tell('failed'); }); // -3：被下一次換頁取代
    c.on('render-process-gone', () => tell('failed'));
    c.on('context-menu', (_e, params) => this.onMenu(params));
    c.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'F6') return;
      e.preventDefault();
      this.win.webContents.focus();
      tell('leave');
    });
    c.on('enter-html-full-screen', () => { this.full = view; this.#place(); });
    c.on('leave-html-full-screen', () => { this.full = null; this.#place(); });
    c.ipc.on('media', (e, m) => { if (e.senderFrame === c.mainFrame && isInside(e.senderFrame.url)) tell('media', { media: readMedia(m) }); });
    c.loadURL(HOME[name]).catch(() => {}); // 失敗由 did-fail-load 處理
    return view;
  }

  /** 顯示其中一個網站；name 空白就全部藏起來，播放不受影響。 */
  show(name, rect) {
    if (!this.win || this.win.isDestroyed() || (name && !Object.hasOwn(HOME, name))) return;
    if (name && !this.views.has(name)) this.#create(name);
    if (rect) this.rect = rect.map((v) => Math.max(0, Math.round(Number(v) || 0)));
    this.shown = name;
    this.#place();
  }

  #place() {
    const [width, height] = this.win.getContentSize();
    for (const [name, view] of this.views) {
      const full = this.full === view;
      const [x, y, w, h] = full ? [0, 0, width, height] : this.rect || [0, 0, 0, 0];
      view.setBounds({ x, y, width: w, height: h });
      view.setVisible(full || name === this.shown);
      if (w) view.webContents.setZoomFactor(Math.max(0.6, Math.min(1, w / COMFORTABLE)));
    }
  }

  act(name, action, value) {
    const c = this.views.get(name)?.webContents;
    if (!c) return;
    switch (action) {
      case 'back': c.navigationHistory.goBack(); break;
      case 'forward': c.navigationHistory.goForward(); break;
      case 'home': c.loadURL(HOME[name]).catch(() => {}); break;
      case 'reload': if (isInside(c.getURL())) c.reload(); else c.loadURL(HOME[name]).catch(() => {}); break;
      case 'focus': c.focus(); break;
      case 'outside': this.#outside(c.getURL()); break;
      case 'mute': c.setAudioMuted(Boolean(value)); break;
      case 'play': case 'pause': case 'next': case 'previous': case 'volume': c.send('command', action); break;
      case 'seek': c.send('command', action, Number(value) || 0); break;
      default:
    }
  }

  /** 擷取這個網站的聲音時用的來源。 */
  frame(name) { return this.views.get(name)?.webContents.mainFrame; }

  /** 登出：清掉這個程式裡的 YouTube 登入與瀏覽資料，不影響使用者的瀏覽器。 */
  async clear() {
    this.destroy();
    await this.#session().clearStorageData();
    await this.session.clearCache();
  }

  destroy() {
    const views = [...this.views.values()];
    this.views.clear();
    this.full = null;
    for (const view of views) {
      if (this.win && !this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close();
    }
  }
}

module.exports = { Sites, isInside, readMedia };
