'use strict';
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { normalizeSchedule, normalizeSkip, overlaps, latestOccurrence, nextOccurrence } = require('./schedule');
const { fail, msg } = require('./i18n');

// 由網路播放的音源。有人切到唱盤、HDMI 等其他音源時，結束時間到了也不去打斷。
const NETWORK_SOURCES = ['Playlist', 'Radio', 'Receiver', 'UpnpAv', 'NetAux', 'Spotify', 'TIDAL', 'Qobuz'];

/**
 * 依排程開始與結束播放。事件：change、failed（同一次播放連續失敗數次時只發一次）。
 *
 * 每次播放以「開始那天的日期」識別，執行成功才記錄，因此：
 *   - 播放器離線時會重試，直到該時段結束
 *   - 電腦晚開機或從睡眠恢復時，只要還在時段內就會補播
 *   - 重新啟動程式不會重複播放；使用者中途手動停止後也不會再被打開
 */
class Scheduler extends EventEmitter {
  constructor(controller, settings, { now = Date.now, tickMs = 1000, retryMs = 30000, endGraceMs = 30 * 60000, wakeMs = 2000, playMs = 20000, log = () => {} } = {}) {
    super();
    Object.assign(this, { controller, settings, now, tickMs, retryMs, endGraceMs, wakeMs, playMs, log });
    this.busy = new Set(); // 正在執行動作的播放器
    this.attempts = new Map(); // 排程 id → { job, count, at }
    this.results = new Map(); // 排程 id → { ok, text, at }
    this.playing = new Map(); // 播放器 udn → 佇列目前播放的位置
  }

  start() { this.timer = setInterval(() => this.tick(), this.tickMs); this.tick(); }
  stop() {
    clearInterval(this.timer);
    this.stopped = true;
    for (const udn of this.playing.keys()) this.#savePosition(udn);
  }

  get schedules() { return this.settings.get('schedules'); }
  get skip() { return this.settings.get('skipDates'); }
  get active() { return this.schedules.some((s) => s.enabled); }
  #runs(id) { return this.settings.get('scheduleRuns')[id] || {}; }
  #mark(id, patch) {
    this.settings.update({ scheduleRuns: { ...this.settings.get('scheduleRuns'), [id]: { ...this.#runs(id), ...patch } } });
  }

  // ---- 編輯 ---------------------------------------------------------------

  list() {
    const now = this.now();
    const result = (id) => { const r = this.results.get(id); return r ? { ...r, text: String(r.text) } : null; };
    return {
      items: this.schedules.map((s) => {
        const current = s.enabled ? this.#current(s, now) : null;
        const next = s.enabled && !current ? nextOccurrence(s, now, this.skip) : null;
        return { ...s, current: current && { end: current.end }, next: next && { start: next.start }, result: result(s.id) };
      }),
      skip: this.skip,
    };
  }

  /** 新增或修改。時段已經開始時不會馬上播放，但仍會在結束時間停止。 */
  save(input) {
    const s = normalizeSchedule({ ...input, id: input.id || randomUUID() });
    this.#checkOverlap(s);
    const list = this.schedules;
    this.settings.update({ schedules: list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s] });
    this.results.delete(s.id);
    this.attempts.delete(s.id);
    this.#baseline(s);
    this.emit('change');
    return s.id;
  }

  setEnabled(id, enabled) {
    const s = this.#find(id);
    return this.save({ ...s, enabled: Boolean(enabled) });
  }

  remove(id) {
    const { [id]: _removed, ...runs } = this.settings.get('scheduleRuns');
    this.settings.update({ schedules: this.schedules.filter((s) => s.id !== id), scheduleRuns: runs });
    this.emit('change');
  }

  saveSkip(list) {
    const latest = () => this.schedules.map((s) => this.#latest(s, this.now())?.key);
    const before = latest();
    this.settings.update({ skipDates: normalizeSkip(list) });
    // 取消今天的「不播放」時，若時段已經開始，同樣不要突然播放。
    const after = latest();
    this.schedules.forEach((s, i) => { if (after[i] !== before[i]) this.#baseline(s); });
    this.emit('change');
  }

  /** 立即播放排程內容，用來確認設定。不影響排定的時間。 */
  async runNow(id) {
    const s = this.#find(id);
    if (this.busy.has(s.udn)) throw fail('這台播放器正在執行排程，請稍候');
    this.busy.add(s.udn);
    try { await this.#begin(s); } finally { this.busy.delete(s.udn); }
  }

  #find(id) {
    const s = this.schedules.find((x) => x.id === id);
    if (!s) throw fail('找不到這個排程');
    return s;
  }

  #unchanged(s) { return JSON.stringify(this.schedules.find((x) => x.id === s.id)) === JSON.stringify(s); }

  #checkOverlap(s) {
    const other = s.enabled && this.schedules.find((x) => x.enabled && x.id !== s.id && x.udn === s.udn && overlaps(x, s));
    if (other) throw fail('和同一台播放器的「{0}」（{1}–{2}）時間重疊', other.name, other.start, other.end);
  }

  /** 把已經過去的開始、結束時間視為處理過。 */
  #baseline(s) {
    const now = this.now();
    const o = latestOccurrence(s, now, this.skip);
    this.#mark(s.id, { started: o?.key ?? '', ended: o && now >= o.end ? o.key : '' });
  }

  // ---- 執行 ---------------------------------------------------------------

  /** 最近一次播放。已經開始的那一次，即使事後把當天設為不播放，仍要在結束時間停止。 */
  #latest(s, now) {
    const unskipped = latestOccurrence(s, now, []);
    if (unskipped && this.#runs(s.id).started === unskipped.key) return unskipped;
    return latestOccurrence(s, now, this.skip);
  }

  #current(s, now) {
    const o = this.#latest(s, now);
    return o && now < o.end ? o : null;
  }

  #due(s, now) {
    const o = this.#latest(s, now);
    if (!o) return null;
    const runs = this.#runs(s.id);
    if (now < o.end) return runs.started === o.key ? null : { type: 'start', key: o.key };
    // 這一次從來沒有開始播放，就不要去停止別人正在聽的音樂。
    if (runs.started !== o.key || runs.ended === o.key || now >= o.end + this.endGraceMs) return null;
    return { type: 'end', key: o.key };
  }

  #savePosition(udn) {
    this.settings.update({ positions: { ...this.settings.get('positions'), [udn]: this.playing.get(udn) } });
  }

  /** 需要接續的播放器：播放時記下位置，停止後存檔；播放中也每分鐘存一次，以防電腦突然關機。不論是排程結束、手動待機或播放器自己待機都適用。 */
  #track() {
    for (const udn of new Set(this.schedules.filter((s) => s.enabled && s.content.from === 'resume').map((s) => s.udn))) {
      const d = this.controller.devices.get(udn);
      if (!d?.online || this.busy.has(udn)) continue; // 正在開始或結束時，秒數可能是從頭播放的
      const now = d.queuePosition;
      const last = this.playing.get(udn);
      if (!now) {
        if (last) { this.#savePosition(udn); this.playing.delete(udn); }
      } else if (!(last && last.uri === now.uri && now.seconds < 3)) {
        // 進入待機的瞬間秒數會先歸零、狀態才改變，所以同一首剛歸零時先不採用。
        this.playing.set(udn, now);
        const saved = this.settings.get('positions')[udn];
        if (saved?.uri !== now.uri || Math.abs(now.seconds - saved.seconds) >= 60) this.#savePosition(udn);
      }
    }
  }

  /** 檢查到期的排程。回傳的 Promise 在這次觸發的動作都完成後結束。 */
  tick() {
    this.#track();
    const now = this.now();
    const jobs = this.schedules.filter((s) => s.enabled && !this.busy.has(s.udn))
      .map((s) => ({ s, job: this.#due(s, now) })).filter((x) => x.job)
      .sort((a, b) => (a.job.type === b.job.type ? 0 : a.job.type === 'end' ? -1 : 1));
    const byPlayer = new Map();
    for (const x of jobs) {
      const last = this.attempts.get(x.s.id);
      if (last?.job === `${x.job.type}${x.job.key}` && now - last.at < this.retryMs && now >= last.at) continue;
      byPlayer.set(x.s.udn, [...(byPlayer.get(x.s.udn) || []), x]);
    }
    return Promise.all([...byPlayer].map(async ([udn, list]) => {
      this.busy.add(udn);
      try { for (const { s, job } of list) await this.#execute(s, job); } finally { this.busy.delete(udn); }
    }));
  }

  async #execute(s, { type, key }) {
    const job = `${type}${key}`;
    try {
      const text = type === 'start' ? await this.#begin(s) : await this.#finish(s);
      // 執行期間被刪除或修改就不要覆蓋新的記錄。
      if (!this.#unchanged(s)) return;
      this.#mark(s.id, type === 'start' ? { started: key } : { ended: key });
      this.attempts.delete(s.id);
      this.results.set(s.id, { ok: true, text, at: this.now() });
      this.log(`排程「${s.name}」：${text}`);
    } catch (e) {
      if (!this.#unchanged(s)) return;
      const last = this.attempts.get(s.id);
      const count = last?.job === job ? last.count + 1 : 1;
      this.attempts.set(s.id, { job, count, at: this.now() });
      const text = msg(type === 'start' ? '無法開始播放：{0}' : '無法停止播放：{0}', e);
      this.results.set(s.id, { ok: false, text, at: this.now() });
      this.log(`排程「${s.name}」${text}`);
      if (count === 3) this.emit('failed', { name: s.name, text: String(text) });
    }
    this.emit('change');
  }

  #device(s) {
    const d = this.controller.devices.get(s.udn);
    if (!d?.online) throw fail('播放器離線');
    return d;
  }

  async #until(fn, ms, message) {
    const end = Date.now() + ms;
    while (!fn()) {
      if (this.stopped) throw fail('程式正在結束');
      if (Date.now() > end) throw fail(message);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async #begin(s) {
    const d = this.#device(s);
    const resume = s.content.from === 'resume' ? this.settings.get('positions')[s.udn] : null;
    // 先確認內容可以播放，再喚醒播放器。
    let preset;
    if (s.content.type === 'radio') {
      preset = this.#preset(d, s.content);
    } else if (!d.playlistIds().length) {
      throw fail('播放佇列是空的');
    }
    const volumeDevice = this.controller.volumeDevice(s.udn);
    let woke = false;
    for (const x of new Set([d, volumeDevice].filter(Boolean))) {
      if (!x.snapshot().standby) continue;
      await x.setStandby(false);
      await this.#until(() => !x.snapshot().standby, this.playMs, '播放器沒有從待機喚醒');
      woke = true;
    }
    // 喚醒時 LINN 會套用自己的開機音量；等它完成再設定，才不會被蓋掉。
    if (woke) await new Promise((r) => setTimeout(r, this.wakeMs));
    // 先調音量再播放，避免一開始就太大聲。
    if (s.volume !== null && volumeDevice) {
      await this.controller.command(s.udn, 'setVolume', [s.volume]);
      if (volumeDevice.volumeInfo.mute) await this.controller.command(s.udn, 'setMute', [false]);
    }
    if (preset) {
      await d.playRadio(preset);
    } else {
      if (s.content.repeat && !d.transport.repeat) await d.setRepeat(true);
      await d.playPlaylist(s.content.from);
    }
    const type = preset ? 'Radio' : 'Playlist';
    await this.#until(() => d.sourceType === type && d.transportState === 'Playing', this.playMs, '播放器沒有開始播放');
    if (resume) {
      // 已經在播放了；跳轉失敗不算排程失敗，否則重試會打斷音樂。
      for (let i = 0; ; i++) {
        try {
          return await d.restoreQueuePosition(resume) ? msg('已從上次的位置接續播放') : msg('已開始播放');
        } catch (e) {
          this.log(`無法回到上次的位置：${e.message}`);
          if (i >= 2 || this.stopped) return msg('已開始播放，但無法回到上次的位置，從頭播放這一首');
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }
    return msg('已開始播放');
  }

  /** 電台預設的編號可能因為重新同步而改變，所以依網址、名稱找回同一台。 */
  #preset(d, { id, uri, title }) {
    const list = [...d.presets].map(([key, p]) => ({ id: key, ...p }));
    const hit = list.find((p) => uri && p.uri === uri) || list.find((p) => p.id === id && p.title === title) || list.find((p) => title && p.title === title);
    if (!hit) throw fail('找不到電台「{0}」', title);
    return hit.id;
  }

  async #finish(s) {
    const now = this.now();
    const follow = this.schedules.find((x) => x.id !== s.id && x.enabled && x.udn === s.udn && this.#current(x, now));
    if (follow) return msg('接著由「{0}」播放', follow.name);
    const d = this.#device(s);
    if (d.snapshot().standby) return msg('播放器已經在待機');
    if (!NETWORK_SOURCES.includes(d.sourceType)) return msg('播放器正在使用其他音源，沒有停止');
    if (s.endAction === 'standby') {
      await d.setStandby(true);
      await this.#until(() => d.snapshot().standby, this.playMs, '播放器沒有進入待機');
      return msg('已進入待機');
    }
    // 能暫停就暫停，「接續上次的位置」才接得回去。
    if (d.transport.live) {
      await d.pause();
      await this.#until(() => !d.transport.live, this.playMs, '播放器沒有停止');
    }
    return msg('已停止播放');
  }
}

module.exports = { Scheduler };
