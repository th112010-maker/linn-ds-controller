'use strict';
// Songcast：模擬 LINN 真的用 UDP 加入、收聲音、要求補送與離開。
const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { Settings } = require('../src/core/settings');
const { Controller } = require('../src/core/controller');
const { audioMessage, parse, latencyUnits } = require('../src/core/songcast');
const { MockDS } = require('./mock/mock-ds');

const until = async (fn, what, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) assert.fail(`逾時：${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function setup(t, configs = [{}], cast = {}, options = {}) {
  const ds = [];
  for (const [i, c] of configs.entries()) ds.push(await new MockDS({ id: `0${i + 1}`, ...c }).start());
  const store = new Settings();
  store.update({ scanRanges: [], scanOnStart: false, castPort: 56000 + Math.floor(Math.random() * 4000), ...options });
  const c = new Controller(store, { multicast: false, deviceOptions: { tickMs: 250, retryMs: 400, eventGraceMs: 600 }, casterOptions: { connectMs: 1500, lostMs: 400, ...cast } });
  c.wakeMs = 50;
  await c.start();
  for (const d of ds) await c.addLocation(d.location, { force: true });
  await until(() => ds.every((d) => c.snapshot(d.udn).online), '播放器連線');
  // 和擷取端一樣：每 20 毫秒一段 24 位元 little-endian 的聲音，長度不是封包的整數倍
  const tone = Buffer.alloc(5760);
  for (let i = 0; i < tone.length; i += 3) tone.writeIntLE((i % 6 ? 9000 : -9000) * 256, i, 3);
  const feed = setInterval(() => c.caster.push(tone), 20);
  t.after(async () => { clearInterval(feed); await c.stop(); await Promise.all(ds.map((d) => d.stop())); });
  return { c, ds };
}
const actions = (d) => d.calls.filter((x) => /^(Set|Play|Stop|Delete|Insert|Seek)/.test(x.action)).map((x) => `${x.service}.${x.action}`);

test('Songcast 封包格式：標頭、延遲單位與補送要求', () => {
  const data = Buffer.alloc(12);
  const m = audioMessage({ frame: 7, sampleStart: 1344, latencyMs: 100, samples: 2, flags: 0, data });
  assert.equal(m.toString('latin1', 0, 4), 'Ohm ');
  assert.deepEqual([m[4], m[5], m.readUInt16BE(6)], [1, 3, m.length]);
  assert.equal(m.length, 8 + 50 + 3 + 12);
  assert.deepEqual([m[8], m[9] & 2, m.readUInt16BE(10), m.readUInt32BE(12)], [50, 2, 2, 7]);
  assert.equal(m.readUInt32BE(20), 100 * 48000 * 256 / 1000, '延遲以 1/(48000×256) 秒為單位');
  assert.equal(latencyUnits(100), 1228800);
  assert.equal(m.readBigUInt64BE(28), 1344n);
  assert.deepEqual([m.readUInt32BE(44), m[54], m[55], m.toString('latin1', 58, 61)], [48000, 24, 2, 'PCM']);
  const resend = Buffer.from('4f686d200107001400000002000000050000000a', 'hex');
  assert.deepEqual(parse(resend), { type: 7, frames: [5, 10] });
  assert.equal(parse(Buffer.from('HTTP/1.1 200')), null);
});

test('Songcast：播放器真的收到聲音，延遲短，停止後回到原本的音源', async (t) => {
  const { c, ds: [d] } = await setup(t);
  d.set({ senderUri: 'ohu://10.0.0.5:51970', senderMetadata: '<DIDL-Lite/>' });
  await c.castStart(d.udn);
  assert.deepEqual(c.caster.state, { mode: 'songcast', udn: d.udn, connected: true });
  await until(() => d.heard?.frames > 100, '收到聲音');
  const h = d.heard;
  assert.equal(h.mode, 'songcast');
  assert.deepEqual([h.rate, h.bits, h.channels, h.lossless, h.codec, h.samples], [48000, 24, 2, true, 'PCM', 192]);
  assert.equal(h.latency, latencyUnits(200), '預設 200 毫秒');
  assert.equal(h.loud, 9000, '聲音內容正確（big-endian）');
  assert.equal(h.gaps, 0, '封包連續');
  assert.match(h.track.uri, new RegExp(`^ohu://127\\.0\\.0\\.1:${c.settings.get('castPort')}$`), '使用設定的連接埠');
  assert.match(h.track.metadata, /電腦的聲音/);
  assert.equal(d.s.source, 2, '切到 Songcast 音源');
  assert.ok(!c.caster.server, '沒有開電台串流');
  await c.caster.stop();
  assert.equal(c.caster.state, null);
  assert.deepEqual([d.s.source, d.s.senderUri, d.s.senderMetadata], [0, 'ohu://10.0.0.5:51970', '<DIDL-Lite/>'], '還原原本的音源與 Songcast 來源');
  assert.equal(c.caster.socket, null, '停止後不再開放連接埠');
});

test('Songcast：使用設定的延遲；漏收的封包會補送', async (t) => {
  const { c, ds: [d] } = await setup(t, [{ dropFrame: 20 }], {}, { songcastLatency: 60 });
  await c.castStart(d.udn);
  await until(() => d.heard?.resent.includes(20), '補送第 20 個封包');
  assert.equal(d.heard.latency, latencyUnits(60));
  await c.caster.stop();
  assert.deepEqual([d.s.source, d.s.senderUri], [0, ''], '原本沒有 Songcast 來源：切回原本的音源並清掉這台電腦的位址');
  assert.ok(!d.songcast, '播放器已離開');
});

test('Songcast：只有選取的播放器收得到，其他封包不理會', async (t) => {
  const { c, ds: [d] } = await setup(t);
  await c.castStart(d.udn);
  const port = c.settings.get('castPort');
  const other = dgram.createSocket('udp4');
  const got = [];
  other.on('message', (m) => got.push(m));
  await new Promise((r) => other.bind(0, '127.0.0.2', r));
  t.after(() => other.close());
  const join = Buffer.from('4f686d2001000008', 'hex');
  other.send(join, port, '127.0.0.1');
  other.send(Buffer.from('garbage'), port, '127.0.0.1');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(got.length, 0, '別的裝置');
  assert.ok(c.caster.state.connected);
  const before = d.heard.frames;
  await until(() => d.heard.frames > before + 20, '選取的播放器照常收到');
});

test('Songcast：被防火牆擋住時說明原因，並把播放器還原', async (t) => {
  const { c, ds: [d] } = await setup(t, [{ stream: false }], { connectMs: 800 });
  await assert.rejects(c.castStart(d.udn), (e) => e.code === 'CAST_BLOCKED' && /客廳.*防火牆/.test(e.message));
  assert.deepEqual([c.caster.state, d.s.source, d.s.senderUri], [null, 0, '']);
});

test('Songcast：在別處改播別的音源就結束傳送，不搶回來', async (t) => {
  const { c, ds: [d] } = await setup(t);
  await c.castStart(d.udn);
  await until(() => d.heard?.frames > 10, '收到聲音');
  await c.command(d.udn, 'playTrack', [d.tracks[1].id]);
  const count = actions(d).length;
  await until(() => !c.caster.state, '結束傳送');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(actions(d).slice(count), [], '沒有再下任何指令');
  assert.deepEqual([d.s.source, d.s.state], [0, 'Playing']);
});

test('Songcast：沒有 Songcast 音源的機種，或設定成電台串流時，改用電台串流', async (t) => {
  const { c, ds: [a, b] } = await setup(t, [{ songcast: false }, { room: '書房' }]);
  await c.castStart(a.udn);
  assert.equal(c.caster.state.mode, 'radio');
  await until(() => a.heard?.type === 'audio/wav', '舊機種收到電台串流');
  c.settings.update({ castMode: 'radio' });
  await c.castStart(b.udn);
  assert.equal(c.caster.state.mode, 'radio');
  assert.deepEqual([a.s.source, a.s.channel], [0, null], '先還原前一台');
  c.settings.update({ castMode: 'songcast' });
  await c.castStart(b.udn);
  assert.equal(c.caster.state.mode, 'songcast', '換方式時先停掉電台串流');
  assert.equal(c.caster.server, null);
  assert.equal(b.s.source, 2);
});
