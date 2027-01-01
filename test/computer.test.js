'use strict';
// 「這台電腦」播放器：佇列、播放順序與錯誤處理。聲音由介面播放，這裡用 engine 事件代替。
const test = require('node:test');
const assert = require('node:assert/strict');
const { ComputerDevice, COMPUTER_UDN, resources } = require('../src/core/computer');
const { Controller } = require('../src/core/controller');
const { Settings } = require('../src/core/settings');
const { MockDS } = require('./mock/mock-ds');
const { MockServer } = require('./mock/mock-server');

const didl = (title, res) => `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="1"><dc:title>${title}</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class>${res}</item></DIDL-Lite>`;
const song = (n, base = 'http://127.0.0.1:9') => ({ uri: `${base}/t/${n}.flac`, metadata: didl(`曲目 ${n}`, `<res protocolInfo="http-get:*:audio/flac:*" duration="0:03:00" sampleFrequency="96000" bitsPerSample="24" bitrate="576000">${base}/t/${n}.flac</res>`) });
const songs = (count, base) => Array.from({ length: count }, (_, i) => song(i + 1, base));

function setup(count = 0, base) {
  const d = new ComputerDevice();
  const sent = [];
  const problems = [];
  d.on('engine', (m) => sent.push(m));
  d.on('problem', (text) => problems.push(text));
  if (count) d.addTracks(songs(count, base), 'replace');
  return {
    d, sent, problems,
    title: () => d.snapshot().track.title,
    state: () => d.snapshot().transport.state,
    titles: () => d.lists().playlist.map((x) => x.title),
    report: (type, more) => d.report({ type, seq: d.seq, seconds: 0, duration: 180, ...more }),
  };
}
const until = async (fn, what) => {
  const end = Date.now() + 8000;
  while (!fn()) {
    if (Date.now() > end) assert.fail(`逾時:${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('電腦播放：加入曲目就播放，播完接下一首，整個佇列播完就停在第一首', () => {
  const x = setup(2);
  assert.equal(x.state(), 'Buffering');
  assert.deepEqual([x.sent.at(-1).cmd, x.sent.at(-1).play, x.sent.at(-1).uri], ['load', true, 'http://127.0.0.1:9/t/1.flac']);
  x.report('playing', { seconds: 1 });
  const s = x.d.snapshot();
  assert.deepEqual([s.transport.state, s.time.seconds, s.time.duration, s.track.title], ['Playing', 1, 180, '曲目 1']);
  assert.deepEqual(s.format, { codec: 'FLAC', lossless: true, sampleRate: 96000, bitDepth: 24, bitRate: 4608000 });
  x.report('ended');
  assert.equal(x.title(), '曲目 2');
  x.report('ended');
  assert.deepEqual([x.state(), x.title(), x.sent.at(-1).cmd], ['Stopped', '曲目 1', 'stop']);
});

test('電腦播放：上一首遲到的回報不影響目前的曲目', () => {
  const x = setup(3);
  const old = x.d.seq;
  x.d.next();
  x.d.report({ type: 'ended', seq: old });
  x.d.report({ type: 'error', seq: old });
  assert.equal(x.title(), '曲目 2');
});

test('電腦播放：暫停、繼續、跳轉與重新載入介面後從原本的位置接續', () => {
  const x = setup(1);
  x.report('playing');
  x.d.togglePlay();
  assert.deepEqual([x.state(), x.sent.at(-1).cmd], ['Paused', 'pause']);
  x.d.seek(90);
  assert.deepEqual([x.sent.at(-1).cmd, x.sent.at(-1).seconds], ['seek', 90]);
  x.d.report({ type: 'ready' });
  assert.deepEqual([x.sent.at(-1).cmd, x.sent.at(-1).seconds, x.sent.at(-1).play], ['load', 90, false]);
  x.d.togglePlay();
  assert.deepEqual([x.state(), x.sent.at(-1).cmd], ['Buffering', 'play']);
  x.d.detach(); // 視窗關閉
  assert.equal(x.state(), 'Paused');
});

test('電腦播放：加到最後、下一首與立即播放的位置', () => {
  const x = setup(2);
  x.d.addTracks([song(3)], 'end');
  x.d.addTracks([song(4)], 'next');
  assert.deepEqual(x.titles(), ['曲目 1', '曲目 4', '曲目 2', '曲目 3']);
  assert.equal(x.title(), '曲目 1');
  x.d.addTracks([song(5), song(6)], 'now');
  assert.deepEqual(x.titles(), ['曲目 1', '曲目 5', '曲目 6', '曲目 4', '曲目 2', '曲目 3']);
  assert.equal(x.title(), '曲目 5');
  assert.deepEqual(x.d.addTracks(songs(1200), 'end'), { added: 994, total: 1200 });
  assert.throws(() => x.d.addTracks([song(1)], 'end'), /播放佇列已滿/);
});

test('電腦播放：移動與移除曲目', () => {
  const x = setup(4);
  const ids = x.d.lists().playlist.map((i) => i.id);
  x.d.moveTrack(ids[3], 0);
  x.d.moveTrack(ids[0], ids[2]);
  assert.deepEqual(x.titles(), ['曲目 4', '曲目 2', '曲目 3', '曲目 1']);
  assert.equal(x.title(), '曲目 1');
  assert.throws(() => x.d.moveTrack(ids[1], 999), /剛剛變更過/);
  x.d.playTrack(ids[1]);
  x.d.removeTrack(ids[1]); // 移除正在播的，接著播下一首
  assert.deepEqual([x.title(), x.state()], ['曲目 3', 'Buffering']);
  x.d.playTrack(ids[0]);
  x.d.removeTrack(ids[0]); // 後面沒有了
  assert.deepEqual([x.title(), x.state()], ['曲目 4', 'Stopped']);
  x.d.clearPlaylist();
  assert.deepEqual([x.titles(), x.title(), x.state()], [[], '', 'Stopped']);
  assert.throws(() => x.d.play(), /佇列是空的/);
});

test('電腦播放：隨機播放時每首都輪到一次，重複播放會接回開頭', () => {
  const x = setup(8);
  x.d.setShuffle(true);
  const heard = [x.title()];
  for (let i = 0; i < 7; i++) { x.report('ended'); heard.push(x.title()); }
  assert.equal(new Set(heard).size, 8);
  x.d.setRepeat(true);
  x.report('ended');
  assert.deepEqual([x.title(), x.state()], [heard[0], 'Buffering']);
  x.d.setShuffle(false);
  x.d.playTrack(x.d.lists().playlist[0].id);
  x.d.previous();
  assert.equal(x.title(), '曲目 8');
});

test('電腦播放：音量不超過上限，並可靜音', () => {
  const x = setup();
  x.d.setVolume(90, 60);
  x.d.stepVolume(1, 60);
  assert.equal(x.d.volumeInfo.value, 60);
  x.d.setMute(true);
  assert.deepEqual({ ...x.sent.at(-1), seq: 0 }, { cmd: 'volume', seq: 0, volume: 60, mute: true });
});

test('電腦播放：不能播的曲目說明原因並跳到下一首，連不到伺服器就停止', async (t) => {
  const srv = await new MockServer({ audio: (url) => (url.includes('/1.') ? { type: 'audio/x-dsf', data: Buffer.from('DSD ') } : null) }).start();
  t.after(() => srv.stop());
  const x = setup(3, `http://127.0.0.1:${srv.port}`);
  x.report('error');
  await until(() => x.problems.length === 1, '第一首的說明');
  assert.match(x.problems[0], /無法播放「曲目 1」的音樂格式/);
  assert.equal(x.title(), '曲目 2');
  x.report('error');
  await until(() => x.problems.length === 2, '第二首的說明');
  assert.match(x.problems[1], /找不到「曲目 2」/);
  x.report('error');
  await until(() => x.problems.length === 3, '第三首的說明');
  assert.equal(x.state(), 'Stopped'); // 每一首都不能播，不會一直重複
  const y = setup(3);
  y.report('error');
  await until(() => y.problems.length === 1, '連不到的說明');
  assert.match(y.problems[0], /連不到音樂伺服器/);
  assert.deepEqual([y.state(), y.title()], ['Stopped', '曲目 1']);
});

test('電腦播放：伺服器提供多種格式時，第一種不能播就換下一種', () => {
  const x = setup();
  const metadata = didl('多種格式', '<res protocolInfo="http-get:*:audio/x-dsf:*">http://a/1.dsf</res><res protocolInfo="http-get:*:audio/mpeg:*" bitrate="40000">http://a/1.mp3</res>');
  assert.deepEqual(resources({ uri: 'http://a/1.dsf', metadata }).map((r) => r.uri), ['http://a/1.dsf', 'http://a/1.mp3']);
  x.d.addTracks([{ uri: 'http://a/1.dsf', metadata }], 'replace');
  x.report('error');
  assert.equal(x.sent.at(-1).uri, 'http://a/1.mp3');
  assert.deepEqual([x.d.snapshot().format.codec, x.problems.length], ['MP3', 0]);
});

test('電腦播放：儲存的佇列可以載入，略過不是來自音樂伺服器的曲目', () => {
  const x = setup(2);
  const saved = x.d.queueTracks();
  const r = x.d.restoreQueue([...saved, { uri: 'tidal://track?trackId=1', metadata: '' }], 'replace');
  assert.deepEqual(r, { added: 2, total: 2 });
  assert.match(x.problems[0], /有 1 首不是來自音樂伺服器/);
  assert.throws(() => x.d.restoreQueue([{ uri: 'tidal://track?trackId=1', metadata: '' }], 'end'), /沒有可播放的曲目/);
});

test('「這台電腦」排在播放器清單最後，從音樂庫加入曲目也適用', async (t) => {
  const ds = await new MockDS({ id: '01', room: '書房' }).start();
  const zoo = await new MockDS({ id: '02', room: '龜山' }).start();
  const srv = await new MockServer({ allMusic: true }).start();
  const c = new Controller(new Settings(), { multicast: false });
  const d = new ComputerDevice();
  c.devices.set(d.udn, d);
  await c.start();
  t.after(async () => { await c.stop(); await Promise.all([ds.stop(), zoo.stop(), srv.stop()]); });
  for (const x of [ds, zoo, srv]) await c.addLocation(x.location, { force: true });
  assert.equal(c.deviceList().length, 3);
  assert.equal(c.deviceList().at(-1).udn, COMPUTER_UDN);
  const r = await c.enqueue(COMPUTER_UDN, c.serverList()[0].udn, [{ id: 'big', isContainer: true }], 'now');
  assert.deepEqual([r.added, d.snapshot().playlist.count, d.snapshot().track.title], [120, 120, '曲目 1']);
  c.settings.update({ volumeCap: 40 });
  await c.command(COMPUTER_UDN, 'setVolume', [80]);
  assert.deepEqual([c.snapshot(COMPUTER_UDN).volume.value, c.snapshot(COMPUTER_UDN).volume.limit], [40, 40]);
});
