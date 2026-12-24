'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { expandRanges } = require('../src/core/ranges');
const xml = require('../src/core/xml');
const { request } = require('../src/core/http');
const { parseDidl, trackInfo } = require('../src/core/didl');
const { LinnDevice, decodeIdArray } = require('../src/core/device');
const { parseSsdp } = require('../src/core/discovery');
const { Settings } = require('../src/core/settings');
const { MediaServer } = require('../src/core/mediaserver');
const { fetchDescription } = require('../src/core/upnp');
const { EventServer } = require('../src/core/gena');
const { Controller } = require('../src/core/controller');
const { Scheduler } = require('../src/core/scheduler');
const { normalizeSchedule, overlaps, latestOccurrence, nextOccurrence } = require('../src/core/schedule');
const { MockDS } = require('./mock/mock-ds');
const { MockServer } = require('./mock/mock-server');

const until = async (fn, what = '條件', ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) assert.fail(`逾時:${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};

/** 建立一組模擬裝置與控制器,測試結束後自動清除。 */
async function setup(t, configs = [{}], { settings = {}, server = false } = {}) {
  const ds = [];
  for (const [i, c] of configs.entries()) ds.push(await new MockDS({ id: `0${i + 1}`, ...c }).start());
  const store = new Settings();
  store.update({ scanRanges: [], scanOnStart: false, ...settings });
  const c = new Controller(store, { multicast: false, deviceOptions: { tickMs: 250, retryMs: 400, eventGraceMs: 600 } });
  await c.start();
  for (const d of ds) await c.addLocation(d.location, { force: true });
  const srv = server ? await new MockServer().start() : null;
  if (srv) await c.addLocation(srv.location, { force: true });
  t.after(async () => { await c.stop(); await Promise.all(ds.map((d) => d.stop())); await srv?.stop(); });
  return { c, ds, srv, snap: (i = 0) => c.snapshot(ds[i].udn), cmd: (name, ...args) => c.command(ds[0].udn, name, args) };
}

// ---- 解析 -------------------------------------------------------------------

test('網段格式', () => {
  const all = expandRanges(['192.168.99.0/24']);
  assert.equal(all.length, 254);
  assert.deepEqual([all[0], all.at(-1)], ['192.168.99.1', '192.168.99.254']);
  assert.equal(expandRanges(['192.168.99']).length, 254);
  assert.equal(expandRanges(['192.168.99.*', '192.168.99.5']).length, 254);
  assert.deepEqual(expandRanges(['10.0.0.8-10']), ['10.0.0.8', '10.0.0.9', '10.0.0.10']);
  assert.deepEqual(expandRanges(['10.0.0.255-10.0.1.1']), ['10.0.0.255', '10.0.1.0', '10.0.1.1']);
  assert.equal(expandRanges(['192.168.0.0/16'.replace('/16', '/20')]).length, 4094);
  assert.deepEqual(expandRanges(['', '  ']), []);
  for (const bad of ['192.,168.99', '300.1.1.1', '10.0.0.9-3', 'abc', '1.2.3.4/33', '1.2.3.4/a']) assert.throws(() => expandRanges([bad]), /網段/, bad);
  assert.throws(() => expandRanges(['10.0.0.0/8']), /超過上限/);
});

test('XML:CDATA、跳脫字元、自我結束標籤與註解', () => {
  const doc = xml.parse('<?xml version="1.0"?><!-- <x> --><a:r k="1 &amp; 2"><b/><c>x &lt;y&gt; &#x4e2d;</c><d><![CDATA[<raw>]]></d><e v="a>b">t</e></a:r>');
  const r = xml.child(doc, 'r');
  assert.equal(r.attrs.k, '1 & 2');
  assert.equal(xml.childText(r, 'c'), 'x <y> 中');
  assert.equal(xml.childText(r, 'd'), '<raw>');
  assert.equal(xml.child(r, 'e').attrs.v, 'a>b');
  assert.equal(r.children.length, 4);
  assert.deepEqual(xml.parse('').children, []);
  assert.equal(xml.parse(xml.escape('<&">')).text, '<&">');
});

test('DIDL:實機(Majik DSM + Synology)的中繼資料', () => {
  const t = trackInfo(`<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"><item>
    <dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Late Night &amp; Jazz</dc:title>
    <upnp:albumArtURI xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">http://192.168.99.60:50002/a.jpg</upnp:albumArtURI>
    <upnp:artist xmlns:upnp="u">Midnight Jazz Room</upnp:artist>
    <res protocolInfo="http-get:*:audio/x-mpeg:*" duration="2:05:08">http://192.168.99.60:50002/m/MP3/3.mp3</res></item></DIDL-Lite>`);
  assert.deepEqual([t.title, t.artist, t.duration, t.art], ['Late Night & Jazz', 'Midnight Jazz Room', 7508, 'http://192.168.99.60:50002/a.jpg']);
  assert.equal(parseDidl('<DIDL-Lite><item><albumArtURI>javascript:alert(1)</albumArtURI></item></DIDL-Lite>')[0].art, '');
  assert.equal(trackInfo('garbage', 'http://x/y').uri, 'http://x/y');
});

test('IdArray 與 SSDP', () => {
  assert.deepEqual(decodeIdArray('AAAAHAAAAB0='), [28, 29]);
  assert.deepEqual(decodeIdArray(''), []);
  const m = parseSsdp(Buffer.from('HTTP/1.1 200 OK\r\nLOCATION: http://1.2.3.4:55178/x/Upnp/device.xml\r\nUSN: uuid:abc::urn:x\r\n\r\n'));
  assert.equal(m.headers.location, 'http://1.2.3.4:55178/x/Upnp/device.xml');
});

test('設定:驗證、儲存與損毀的檔案', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linn-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'sub', 'settings.json');
  const s = new Settings(file);
  s.update({ scanRanges: [' 10.0.0.0/24 ', ''], volumeCap: '60' });
  assert.throws(() => s.update({ volumeCap: 50, scanRanges: ['bad'] }), /網段/);
  assert.equal(s.get('volumeCap'), 60, '驗證失敗時不應部分寫入');
  const again = new Settings(file);
  assert.deepEqual(again.get('scanRanges'), ['10.0.0.0/24']);
  fs.writeFileSync(file, '{broken');
  assert.equal(new Settings(file).get('volumeCap'), 100);
});

test('HTTP:連上之後不重試,避免指令重複執行', async (t) => {
  let hits = 0;
  const server = http.createServer(() => { hits++; }); // 收下要求但不回應
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(request(`http://127.0.0.1:${server.address().port}/`, { method: 'POST', body: 'x', timeout: 1500, connectTimeout: 300 }), /逾時/);
  assert.equal(hits, 1);
  await assert.rejects(request('http://127.0.0.1:1/', { timeout: 3000 }), { code: 'ECONNREFUSED' });
});

// ---- 搜尋 -------------------------------------------------------------------

test('跨網段掃描:TCP 探測 + LPEC 識別碼', async (t) => {
  const ds = await new MockDS({ room: '視聽室', model: 'Majik DSM' }).start();
  const server = await new MockServer().start();
  const store = new Settings();
  store.update({ scanRanges: ['127.0.0.1-2'], scanOnStart: false, linnPort: ds.port });
  const c = new Controller(store, { multicast: false, discoveryOptions: { lpecPort: ds.lpecPort, serverProbes: [{ port: server.port, path: '/desc.xml' }] } });
  t.after(async () => { await c.stop(); await ds.stop(); await server.stop(); });
  await c.start();
  const r = await c.scan();
  assert.equal(r.running, false);
  assert.match(r.message, /找到 2 台/);
  await until(() => c.deviceList().length === 1 && c.serverList().length === 1, '裝置出現');
  assert.equal(c.deviceList()[0].room, '視聽室');
  assert.equal(c.deviceList()[0].series, 'Majik');
  await until(() => store.get('known').length === 2, '找到的裝置要記住,下次直接連線');
  assert.deepEqual(await c.addManual(`127.0.0.1:${ds.port}`), [{ kind: 'renderer', udn: ds.udn, name: '視聽室' }]);
  await assert.rejects(c.addManual('not valid!'), /請輸入/);
});

test('只顯示 LINN:其他廠牌的 OpenHome 裝置會被略過', async (t) => {
  const other = await new MockDS({ manufacturer: 'Other Audio' }).start();
  other.udn = 'aaaaaaaa-0000';
  const store = new Settings();
  store.update({ scanOnStart: false });
  const c = new Controller(store, { multicast: false });
  t.after(async () => { await c.stop(); await other.stop(); });
  await c.start();
  assert.equal(await c.addLocation(other.location), null);
  assert.equal(c.deviceList().length, 0);
});

// ---- 控制 -------------------------------------------------------------------

for (const events of ['accept', 'refuse', 'silent']) {
  test(`狀態更新(事件:${events})`, async (t) => {
    const { c, ds, snap } = await setup(t, [{ events }]);
    const mode = events === 'accept' ? 'events' : 'polling';
    await until(() => snap().updateMode === mode, mode);
    ds[0].set({ volume: 33, state: 'Playing', seconds: 12 });
    await until(() => snap().volume.value === 33 && snap().transport.state === 'Playing' && snap().time.seconds >= 12, '外部變更');
    await ds[0].set({ id: ds[0].tracks[1].id, trackCount: 5 });
    await until(() => snap().track.title === 'So What', '換曲');
    ds[0].tracks.pop();
    ds[0].set({});
    await until(() => c.device(ds[0].udn).lists().playlist.length === 2, '佇列變更');
  });
}

for (const [label, config] of [['Transport 服務', {}], ['舊韌體,無 Transport', { transport: false }]]) {
  test(`播放控制(${label})`, async (t) => {
    const { ds: [d], snap, cmd } = await setup(t, [config]);
    await cmd('togglePlay');
    await until(() => snap().transport.state === 'Playing', '播放');
    await cmd('next');
    await until(() => snap().track.title === 'So What', '下一首');
    await cmd('previous');
    await until(() => snap().track.title === 'Blue in Green', '上一首');
    await cmd('seek', 100.7);
    assert.ok(d.s.seconds >= 100 && d.s.seconds <= 101);
    if (config.transport !== false) {
      d.s.trackCount++; // 裝置已經換到下一段，但還沒通知
      await cmd('seek', 50);
      assert.ok(d.s.seconds >= 50 && d.s.seconds <= 51, '編號過期時重新讀取再跳轉');
    }
    await cmd('setRepeat', true);
    await cmd('setShuffle', true);
    await until(() => snap().transport.repeat && snap().transport.shuffle, '重複與隨機');
    await cmd('togglePlay');
    await until(() => snap().transport.state === 'Paused', '暫停');
    await cmd('stop');
    assert.equal(d.s.state, 'Stopped');
    assert.equal(d.calls.some((x) => x.service === 'Transport'), !config.transport && config.transport !== false);
  });
}

test('音量:上限、自訂上限、步進、靜音,拖曳只送最新值', async (t) => {
  const { c, ds: [d], snap, cmd } = await setup(t);
  await cmd('setVolume', 99);
  assert.equal(d.s.volume, 80, '不超過播放器的上限');
  c.settings.update({ volumeCap: 50 });
  await cmd('setVolume', 70);
  assert.equal(d.s.volume, 50, '不超過自訂上限');
  assert.equal(snap().volume.limit, 50);
  await until(() => snap().volume.value === 50, '音量回報');
  await cmd('stepVolume', 1);
  assert.equal(d.s.volume, 50);
  await cmd('stepVolume', -1);
  assert.equal(d.s.volume, 49);
  await cmd('setVolume', -5);
  assert.equal(d.s.volume, 0);
  await assert.rejects(cmd('setVolume', 'loud'), /不正確/);
  await cmd('setMute', true);
  await until(() => snap().volume.mute, '靜音');
  d.calls.length = 0;
  await Promise.all(Array.from({ length: 30 }, (_, i) => cmd('setVolume', i + 1)));
  await until(() => d.s.volume === 30, '最後的值');
  assert.ok(d.calls.filter((x) => x.action === 'SetVolume').length <= 3, '中間值應合併');
});

test('沒有音量控制的 DS:改用同房間的前級,否則明確告知', async (t) => {
  const { c, ds, snap, cmd } = await setup(t, [{ volume: false, model: 'Klimax DS' }, { room: '別處' }, { model: 'Klimax Kontrol' }]);
  assert.equal(snap().volume.via, 'Klimax Kontrol');
  await cmd('setVolume', 22);
  assert.deepEqual([ds[1].s.volume, ds[2].s.volume], [40, 22]);
  await c.forget(ds[2].udn);
  assert.equal(snap().volume, null);
  await assert.rejects(cmd('setVolume', 10), /沒有音量控制/);
});

test('音源、待機、電台、Pins', async (t) => {
  const { c, ds: [d], snap, cmd } = await setup(t);
  await until(() => c.device(d.udn).lists().radio[0]?.title === 'Radio Paradise' && c.device(d.udn).pins.length === 1, '清單');
  assert.deepEqual(c.device(d.udn).lists().radio.map((r) => r.id), [1, 2], '空的預設要略過');
  await cmd('setSource', 3);
  await until(() => snap().sourceIndex === 3, '切換音源');
  await assert.rejects(cmd('setSource', 42), /找不到/);
  await cmd('playRadio', 2);
  await until(() => snap().sourceIndex === 1 && snap().track.title === 'BBC Radio 3', '電台');
  assert.equal(snap().transport.canPause, false);
  await cmd('togglePlay');
  assert.equal(d.s.state, 'Stopped', '不能暫停的串流改為停止');
  await cmd('setStandby', true);
  await until(() => snap().standby, '待機');
  await cmd('invokePin', 0);
  await until(() => snap().sourceIndex === 0 && snap().transport.state === 'Playing', 'Pin');
  await assert.rejects(cmd('invokePin', 2), /802/);
  await assert.rejects(cmd('close'), /未知的指令/);
  await assert.rejects(cmd('constructor'), /未知的指令/);
});

for (const playlistVersion of [1, 2]) {
  test(`佇列:移動、刪除、清空(Playlist:${playlistVersion})`, async (t) => {
    const { c, ds: [d], cmd } = await setup(t, [{ playlistVersion }]);
    const titles = () => c.device(d.udn).lists().playlist.map((x) => x.title).join();
    await until(() => titles() === 'Blue in Green,So What,月光', '讀取佇列');
    await cmd('moveTrack', d.tracks[2].id, d.tracks[0].id);
    await until(() => titles() === 'Blue in Green,月光,So What', '移動到中間');
    await cmd('moveTrack', d.tracks[2].id, 0);
    await until(() => titles() === 'So What,Blue in Green,月光', '移動到最前');
    await cmd('removeTrack', d.tracks[0].id);
    await until(() => titles() === 'Blue in Green,月光', '刪除');
    await cmd('playTrack', d.tracks[1].id);
    await until(() => c.snapshot(d.udn).track.title === '月光', '指定播放');
    // 移動正在播放的曲目：順序改變，但同一首繼續播放
    const playing = d.tracks[1];
    d.tracks.push(...['a', 'b', 'c'].map((x, i) => ({ ...playing, id: 900 + i, uri: `http://nas/${x}.flac` })));
    d.set({});
    const order = () => d.tracks.map((x) => (x.id === playing.id ? '播' : x.uri.at(-6)));
    const [first] = d.tracks;
    first.uri = 'http://nas/z.flac';
    for (const [after, expected] of [['c', 'zabc播'], ['z', 'z播abc'], ['b', 'zab播c'], [0, '播zabc'], ['z', 'z播abc']]) {
      await cmd('moveTrack', playing.id, after && d.tracks.find((x) => x.uri.at(-6) === after).id);
      assert.equal(order().join(''), expected);
      assert.deepEqual([d.s.id, d.s.state], [playing.id, 'Playing'], '播放不中斷');
    }
    if (playlistVersion === 1) {
      d.tracks.push(...Array.from({ length: 60 }, (_, i) => ({ ...playing, id: 1000 + i })));
      await assert.rejects(cmd('moveTrack', playing.id, 1059), /超過 50 首/);
      await assert.rejects(cmd('moveTrack', playing.id, 7777), /剛剛變更過/);
    }
    await cmd('clearPlaylist');
    await until(() => titles() === '', '清空');
  });
}

for (const playlistVersion of [1, 2]) {
  test(`佇列:播放器拒絕事件訂閱時，移動完成後的清單就是新的(Playlist:${playlistVersion})`, async (t) => {
    const { c, ds: [d], cmd } = await setup(t, [{ playlistVersion, events: 'refuse' }]);
    const shown = () => c.device(d.udn).lists().playlist;
    await until(() => shown().length === 3 && shown().every((x) => x.uri || x.title), '讀取佇列');
    for (let i = 0; i < 6; i++) {
      const list = shown();
      await cmd('moveTrack', list[0].id, list[i % 2 ? 2 : 1].id); // 上一次一完成就用畫面上的代號再移動
      assert.deepEqual(shown().map((x) => x.id), d.tracks.map((x) => x.id), `第 ${i + 1} 次`);
      assert.ok(shown().every((x) => /Blue|What|月光/.test(x.title)), '曲名不必重讀');
    }
    // 換曲後畫面還沒更新，也要認得正在播放的曲目
    await cmd('play');
    d.s.id = d.tracks[1].id;
    await cmd('moveTrack', d.tracks[1].id, 0);
    assert.ok(d.tracks.some((x) => x.id === d.s.id), '正在播放的曲目沒有被刪除');
    // 移除、清空、載入也一樣
    const saved = await c.queueTracks(d.udn);
    await cmd('removeTrack', d.tracks[2].id);
    assert.equal(shown().length, 2);
    await cmd('clearPlaylist');
    assert.equal(shown().length, 0);
    await c.restoreQueue(d.udn, saved, 'replace');
    assert.deepEqual(shown().map((x) => x.id), d.tracks.map((x) => x.id));
    assert.equal(shown().length, 3);
  });
}

test('音樂庫:瀏覽、搜尋、加入佇列', async (t) => {
  const { c, ds: [d], srv } = await setup(t, [{}], { server: true });
  const s = c.server('mock-server-1');
  const root = await s.browse('0');
  assert.deepEqual(root.items.map((i) => [i.title, i.isContainer]), [['夜曲 & 爵士', true], ['空資料夾', true]]);
  const [first] = (await s.browse('a1')).items;
  assert.equal(first.artist, '演奏者');
  assert.equal(first.duration, 181);
  assert.match(first.uri, /^http:\/\/127\.0\.0\.1/, '優先用與伺服器相同的位址');
  const page = await s.browse('big', 100, 100);
  assert.deepEqual([page.returned, page.total], [20, 120]);
  assert.equal((await s.search('曲目 2')).items.length, 1);
  assert.equal((await s.search('沒有')).items.length, 0);

  const put = (items, mode) => c.enqueue(d.udn, 'mock-server-1', items, mode);
  assert.deepEqual(await put([{ isContainer: true, id: 'a1' }], 'end'), { added: 3, total: 3, limited: false });
  assert.equal(d.tracks.length, 6);
  assert.equal(d.tracks[3].uri, `http://127.0.0.1:${srv.port}/t/1.flac`);
  assert.match(d.tracks[3].metadata, /^<DIDL-Lite [^>]*xmlns:dc=.*曲目 1.*<\/DIDL-Lite>$/s);
  await put([first], 'next');
  assert.equal(d.tracks[1].uri, first.uri, '排在目前曲目之後');
  assert.equal(d.s.state, 'Stopped');
  await put([{ isContainer: true, id: 'a1' }], 'now');
  assert.equal(d.s.state, 'Playing');
  assert.equal(d.s.id, d.tracks[1].id);
  d.calls.length = 0;
  await put([{ isContainer: true, id: 'big' }], 'replace');
  assert.equal(d.tracks.length, 120);
  assert.equal(d.s.id, d.tracks[0].id);
  await assert.rejects(put([{ isContainer: true, id: 'empty' }], 'now'), /沒有可直接播放/);
  await until(() => c.device(d.udn).lists().playlist[119]?.title === '曲目 120', '大型佇列');
  assert.ok(d.calls.filter((x) => x.action === 'ReadList').length < 20, '大量加入時應合併讀取');
});

test('音樂庫分類：找出演出者、專輯等資料夾，並取得封面與數量', async (t) => {
  const s = await new MockServer({ catalog: true, search: 'none' }).start();
  t.after(() => s.stop());
  const server = new MediaServer(await fetchDescription(s.location));
  const ids = Object.fromEntries((await server.categories()).map((c) => [c.key, c.id]));
  // 「演出者/專輯」優先於「依演出者分類」；照片裡的「依專輯分類」不能被當成音樂。
  assert.deepEqual(ids, { artists: 'artists', albums: 'albums', tracks: 'all', genres: 'genres', playlists: 'lists' });

  const bach = (await server.browse(ids.artists)).items.find((i) => i.title === '巴哈');
  assert.equal(bach.art, '', '伺服器不提供資料夾封面');
  const peek = await server.peek(bach.id);
  assert.deepEqual([peek.total, peek.unit], [2, 'album']);
  assert.match(peek.art, /\/art\/1\.svg$/);
  assert.deepEqual([(await server.peek('al1')).total, (await server.peek('al1')).unit], [5, 'track']);
  const before = s.calls.length;
  await server.peek(bach.id);
  await server.categories();
  assert.equal(s.calls.length, before, '短時間內不重複讀取');

  const { tracks, limited } = await server.tracksIn(bach.id);
  assert.equal(limited, false);
  assert.equal(tracks.length, 11, '演出者底下兩張專輯的曲目');
  const all = (await server.tracksIn('music')).tracks;
  assert.equal(new Set(all.map((x) => x.uri)).size, all.length, '同一個檔案只收一次');
});

test('加入大型資料夾：超過上限時會標示只讀取了一部分', async () => {
  const track = (n) => ({ id: `t${n}`, uri: `http://nas/${n}.flac`, playable: true });
  const songs = (from, count) => Array.from({ length: count }, (_, i) => track(from + i));
  const box = (id) => ({ id, isContainer: true });
  const read = async (tree) => {
    const server = new MediaServer({});
    server.browse = async (id, start, count) => {
      const items = tree[id].slice(start, start + count);
      return { items, returned: items.length, total: tree[id].length };
    };
    const { tracks, limited } = await server.tracksIn('root');
    return [tracks.length, limited];
  };
  assert.deepEqual(await read({ root: songs(0, 500) }), [500, false], '剛好 500 首不算超過');
  assert.deepEqual(await read({ root: songs(0, 501) }), [500, true]);
  assert.deepEqual(await read({ root: [box('a'), box('b')], a: songs(0, 500), b: songs(500, 1) }), [500, true], '第 501 首在下一張專輯');
  assert.deepEqual(await read({ root: [box('a'), box('b')], a: songs(0, 500), b: songs(0, 9) }), [500, false], '重複的檔案不算');

  const albums = (n) => ({ root: Array.from({ length: n }, (_, i) => box(`d${i}`)), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, [track(i)]])) });
  assert.deepEqual(await read(albums(59)), [59, false]);
  assert.deepEqual(await read(albums(60)), [59, true], '子資料夾太多');
  assert.deepEqual(await read({ root: [box('a')], a: [box('b')], b: [box('c')], c: [track(1)] }), [1, false]);
  assert.deepEqual(await read({ root: [box('a')], a: [box('b')], b: [box('c')], c: [track(1), box('d')], d: [track(2)] }), [1, true], '層數太多');
});

test('沒有分類資料夾的伺服器：只能用資料夾瀏覽', async (t) => {
  const s = await new MockServer().start();
  t.after(() => s.stop());
  assert.deepEqual(await new MediaServer(await fetchDescription(s.location)).categories(), []);
});

test('韌體版本與分貝換算資料', async (t) => {
  const a = await new MockDS({ id: '01' }).start();
  const b = await new MockDS({ id: '02', firmware: '', volume: false }).start();
  t.after(() => Promise.all([a.stop(), b.stop()]));
  const d = new LinnDevice(a.location);
  const e = new LinnDevice(b.location);
  t.after(() => Promise.all([d.close(), e.close()]));
  await Promise.all([d.connect(), e.connect()]);
  await until(() => d.snapshot().firmware.version);
  assert.deepEqual(d.snapshot().firmware, { version: '4.117.592', latest: true });
  const v = d.snapshot().volume;
  assert.equal(((v.value - v.unity) * v.step).toFixed(1), '-41.0');
  assert.equal(e.online, true);
  assert.equal(e.snapshot().firmware.version, '', '沒有韌體服務的播放器仍可使用');
});

test('從 1.x 升級：沒改過的外觀換成深色，自己選的保留', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linn-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'settings.json');
  const load = (data) => { fs.writeFileSync(file, JSON.stringify(data)); return new Settings(file); };
  assert.equal(load({ theme: 'system', volumeCap: 60 }).get('theme'), 'dark');
  assert.equal(load({ theme: 'system', volumeCap: 60 }).get('volumeCap'), 60);
  assert.equal(load({ theme: 'light' }).get('theme'), 'light');
  const s = load({ theme: 'dark' });
  s.update({ theme: 'system' });
  assert.equal(new Settings(file).get('theme'), 'system', '在 2.0 選了跟隨系統就不再更動');
  assert.equal(load({}).get('folderView'), 'grid');
  assert.equal(new Settings().get('language'), 'en', '新安裝以英文為主');
  assert.equal(load({}).get('language'), 'en');
  assert.equal(load({ language: 'zh-Hant' }).get('language'), 'zh-Hant', '已選的語言保留');
  assert.equal(load({ language: 'system' }).get('language'), 'system', '原本跟隨系統的照舊');
  assert.equal(load({ language: 'fr' }).get('language'), 'en');
  assert.equal(load({ folderView: 'list' }).get('folderView'), 'list');
  assert.equal(load({ folderView: 'x' }).get('folderView'), 'grid');
  assert.equal(load({}).get('folderNames'), 'short');
  assert.equal(load({ folderNames: 'full' }).get('folderNames'), 'full');
  assert.equal(load({ folderNames: 'x' }).get('folderNames'), 'short');
  assert.equal(load({}).get('treeWidth'), 0, '沒調整過就依視窗大小決定');
  assert.equal(load({ treeWidth: 320.4 }).get('treeWidth'), 320);
  assert.equal(load({ treeWidth: 5000 }).get('treeWidth'), 0);
});

test('搜尋：依伺服器能力選擇方式', async (t) => {
  const open = async (options) => {
    const srv = await new MockServer(options).start();
    t.after(() => srv.stop());
    return { srv, s: new MediaServer(await fetchDescription(srv.location)), count: (name) => srv.calls.filter((x) => x.action === name).length };
  };
  const limited = await open({ search: 'limited' });
  assert.equal((await limited.s.search('曲目 2')).items.length, 1, '只用伺服器支援的欄位');
  assert.equal(limited.count('Browse'), 0);

  // Synology：沒有搜尋功能，改讀「所有音樂」自行比對
  const none = await open({ search: 'none', allMusic: true });
  const hit = await none.s.search('曲目 11');
  assert.deepEqual([hit.total, hit.limited, hit.items[0].title], [11, false, '曲目 11']);
  assert.match(hit.items[0].metadata, /^<DIDL-Lite .*<\/DIDL-Lite>$/s);
  assert.equal(none.count('Search'), 0);
  const browses = none.count('Browse');
  assert.equal((await none.s.search('夜曲 演奏者')).total, 120, '多個關鍵字可分別符合專輯與演出者');
  const page = await none.s.search('夜曲', 100, 100);
  assert.deepEqual([page.returned, page.total], [20, 120]);
  for (const q of ['a"b\\c', '%', '不存在']) assert.equal((await none.s.search(q)).total, 0, q);
  assert.equal(none.count('Browse'), browses, '內容沒變就不重讀');
  none.srv.updateId++;
  await Promise.all([none.s.search('夜曲'), none.s.search('曲目')]);
  assert.equal(none.count('Browse'), browses * 2, '內容更新後重讀，且同時搜尋只讀一次');

  // 沒有「所有音樂」時逐層讀取；宣稱支援卻失敗時也能用
  for (const search of ['none', 'broken']) assert.equal((await (await open({ search })).s.search('曲目')).total, 3, search);
});

test('Songcast:跟隨與離開', async (t) => {
  const { c, ds, cmd, snap } = await setup(t, [{}, { room: '書房' }]);
  await cmd('joinSongcast', ds[1].udn);
  await until(() => snap().songcast.listeningTo === c.snapshot(ds[1].udn).songcast.senderUri && snap().songcast.listeningTo, '跟隨');
  await cmd('leaveSongcast');
  await until(() => snap().sourceIndex === 0 && !snap().songcast.listeningTo, '離開');
});

test('不論是否正在操作、有沒有即時事件，都能發現播放器離線', async (t) => {
  const events = new EventServer();
  await events.start(0);
  t.after(() => events.stop());
  await Promise.all([[true, 'refuse'], [false, 'refuse'], [true, 'ok'], [false, 'ok']].map(async ([focused, mode], i) => {
    const mock = await new MockDS({ id: `0${i + 1}`, ...(mode === 'refuse' ? { events: mode } : {}) }).start();
    const d = new LinnDevice(mock.location, { events, tickMs: 50, retryMs: 60000 });
    t.after(() => d.close());
    d.focused = focused;
    await d.connect();
    await until(() => d.online && d.snapshot().updateMode === (mode === 'ok' ? 'events' : 'polling'), `${mode} 連線`);
    await mock.stop();
    await until(() => !d.online, `離線（操作中 ${focused}、事件 ${mode}）`, 15000);
  }));
});

test('播放器離線後自動恢復;恢復後事件重新訂閱', async (t) => {
  const { c, ds: [d], snap, cmd } = await setup(t, [{ events: 'refuse' }]);
  const { port } = d;
  await d.stop();
  await until(() => !snap().online, '偵測離線', 10000);
  await assert.rejects(cmd('play'), /離線/);
  const back = new MockDS({ id: '01' });
  await back.start(port);
  t.after(() => back.stop());
  await until(() => snap().online && snap().updateMode === 'events', '恢復', 10000);
  await c.command(back.udn, 'play');
  assert.equal(back.s.state, 'Playing');
});

test('結束時取消所有事件訂閱', async (t) => {
  const { c, ds: [d], snap } = await setup(t);
  await until(() => snap().updateMode === 'events');
  assert.equal(d.subs.size, 10);
  await c.device(d.udn).close();
  assert.equal(d.subs.size, 0);
});

// ---- 排程 -------------------------------------------------------------------

// 2026-12-14 是星期一
const at = (day, hhmm) => new Date(`2026-12-${day}T${hhmm}:00`).getTime();
const plan = (o = {}) => ({ id: 'a', name: '上班', udn: 'x', days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', content: { type: 'playlist' }, ...o });

test('排程時間：星期、跨日、不播放日期與重疊', () => {
  const s = normalizeSchedule(plan());
  const when = (o) => o && [o.key, new Date(o.start).getHours(), new Date(o.end).getDate(), new Date(o.end).getHours()];
  assert.equal(latestOccurrence(s, at(14, '08:59')), null);
  assert.deepEqual(when(latestOccurrence(s, at(14, '09:00'))), ['2026-12-14', 9, 14, 18]);
  assert.equal(nextOccurrence(s, at(18, '10:00')).key, '2026-12-21', '週末不播');
  assert.equal(nextOccurrence(s, at(18, '10:00'), [{ from: '2026-12-21', to: '2026-12-23' }]).key, '2026-12-24', '跳過連假');

  const night = normalizeSchedule(plan({ days: [5], start: '22:00', end: '02:00' }));
  assert.deepEqual(when(latestOccurrence(night, at(19, '01:00'))), ['2026-12-18', 22, 19, 2], '隔天結束');

  const other = (o) => overlaps(s, normalizeSchedule(plan(o)));
  assert.equal(other({ start: '18:00', end: '20:00' }), false, '首尾相接');
  assert.equal(other({ start: '17:59', end: '20:00' }), true);
  assert.equal(other({ days: [0, 6] }), false);
  assert.equal(other({ days: [0], start: '23:00', end: '09:01' }), true, '跨日、跨週');
  assert.equal(overlaps(normalizeSchedule(plan({ days: [6], start: '23:00', end: '01:00' })), normalizeSchedule(plan({ days: [0], start: '00:30', end: '02:00' }))), true, '週六跨到週日');

  for (const [bad, message] of [[{ days: [] }, /至少選擇一天/], [{ end: '09:00' }, /不能相同/], [{ start: '9:00' }, /開始時間/], [{ udn: '' }, /播放器/],
    [{ volume: 101 }, /音量/], [{ content: { type: 'radio' } }, /電台/]]) assert.throws(() => normalizeSchedule(plan(bad)), message);
});

/** 以可調整的時鐘測試排程。 */
async function scheduled(t, config = {}, options = {}) {
  const env = await setup(t, [config], options);
  const clock = { now: at(14, '08:00') };
  const make = () => new Scheduler(env.c, env.c.settings, { now: () => clock.now, retryMs: 30000, wakeMs: 50, playMs: 6000 });
  const sch = make();
  t.after(() => sch.stop());
  const go = async (day, hhmm, who = sch) => { clock.now = at(day, hhmm); await who.tick(); };
  const add = (o = {}) => sch.save({ ...plan(o), id: '', udn: env.ds[0].udn });
  const did = (action) => env.ds[0].calls.filter((x) => x.action === action).length;
  return { ...env, d: env.ds[0], clock, make, sch, go, add, did, item: (i = 0) => sch.list().items[i] };
}

test('排程：喚醒、設定音量、播放電台，到時間進入待機', async (t) => {
  const { d, go, add, did, item, snap } = await scheduled(t);
  d.set({ standby: true, volume: 60, mute: true });
  await until(() => snap().standby, '待機');
  add({ volume: 30, endAction: 'standby', content: { type: 'radio', id: 99, uri: 'http://radio/2', title: 'BBC Radio 3' } });
  await go(14, '08:59');
  assert.equal(d.s.standby, true, '還沒到時間');
  assert.equal(item().next.start, at(14, '09:00'));

  await go(14, '09:00');
  assert.deepEqual([d.s.standby, d.s.volume, d.s.mute, d.s.source, d.s.radioId, d.s.state], [false, 30, false, 1, 2, 'Playing']);
  const order = d.calls.map((x) => x.action).filter((x) => ['SetStandby', 'SetVolume', 'SetId', 'Play'].includes(x));
  assert.deepEqual(order, ['SetStandby', 'SetVolume', 'SetId', 'Play'], '先設音量再播放');
  assert.equal(item().result.ok, true);
  assert.equal(item().current.end, at(14, '18:00'));
  await go(14, '09:01');
  assert.equal(did('SetId'), 1, '同一天只開始一次');

  await go(14, '18:00');
  assert.equal(d.s.standby, true);
  assert.equal(item().next.start, at(15, '09:00'));
});

test('排程：播放佇列、接續位置、重新啟動與假日', async (t) => {
  const { c, d, go, add, did, make, sch } = await scheduled(t);
  d.set({ id: d.tracks[2].id });
  add({ content: { type: 'playlist', from: 'first', repeat: true } });
  await go(14, '11:00'); // 電腦晚開機：補播
  assert.deepEqual([d.s.state, d.s.id, d.s.repeat], ['Playing', d.tracks[0].id, true]);

  // 使用者手動停止後，重新啟動程式也不會再被打開
  await c.command(d.udn, 'pause');
  const again = make();
  await go(14, '11:05', again);
  assert.equal(d.s.state, 'Paused');
  await c.command(d.udn, 'play');
  await until(() => c.snapshot(d.udn).transport.live, '播放中');
  await go(14, '18:00', again);
  assert.equal(d.s.state, 'Paused', '到時間停止');
  assert.equal(did('SeekId'), 1);

  sch.saveSkip([{ from: '2026-12-15', to: '2026-12-16' }]);
  await go(15, '10:00');
  assert.equal(d.s.state, 'Paused', '不播放的日期');
  sch.saveSkip([]);
  await go(15, '10:01');
  assert.equal(d.s.state, 'Paused', '取消假日時不會突然播放');

  sch.save({ ...sch.schedules[0], content: { type: 'playlist', from: 'resume' } });
  d.set({ source: 1, seconds: 77 });
  await until(() => c.snapshot(d.udn).sourceIndex === 1, '切到電台');
  await go(16, '09:00');
  assert.equal(did('SeekId'), 1, '接續上次的位置');
  await go(16, '12:00');
  sch.saveSkip([{ from: '2026-12-16', to: '2026-12-16' }]);
  await go(16, '18:00');
  assert.notEqual(d.s.state, 'Playing', '播放中才設為假日，仍會準時停止');
});

test('排程：離線重試、失敗通知、不打斷其他音源', async (t) => {
  const { c, d, go, add, did, item, sch } = await scheduled(t);
  add();
  const failed = [];
  sch.on('failed', (x) => failed.push(x.text));
  const tracks = d.tracks;
  d.tracks = [];
  d.set({});
  await until(() => c.snapshot(d.udn).playlist.count === 0, '佇列清空');
  for (const time of ['09:00', '09:01', '09:02', '09:03']) await go(14, time);
  assert.deepEqual(failed, ['無法開始播放：播放佇列是空的'], '只通知一次');
  assert.equal(item().result.ok, false);
  d.tracks = tracks;
  d.set({});
  await until(() => c.snapshot(d.udn).playlist.count === 3, '佇列恢復');
  await go(14, '09:04');
  assert.equal(d.s.state, 'Playing', '恢復後自動補播');

  await c.command(d.udn, 'setSource', [3]);
  await until(() => c.snapshot(d.udn).sourceIndex === 3, '切到唱盤');
  const stops = did('Pause') + did('Stop');
  await go(14, '18:00');
  assert.equal(did('Pause') + did('Stop'), stops);
  assert.match(item().result.text, /其他音源/);
});

test('排程：相接、重疊、停用與中途新增', async (t) => {
  const { d, go, add, sch, did, clock } = await scheduled(t);
  add({ name: '上午', end: '12:00' });
  add({ name: '午休', start: '12:00', end: '13:00', content: { type: 'radio', id: 1, title: 'Radio Paradise' } });
  assert.throws(() => add({ start: '11:00', end: '12:30' }), /「上午」.*重疊/);
  await go(14, '09:00');
  await go(14, '12:00');
  assert.deepEqual([d.s.source, d.s.state, did('Pause')], [1, 'Playing', 0], '直接接到下一個排程');
  sch.setEnabled(sch.schedules[1].id, false);
  await go(14, '13:00');
  assert.equal(d.s.state, 'Playing', '停用後不再動作');
  sch.remove(sch.schedules[0].id);
  sch.remove(sch.schedules[0].id);

  await go(14, '14:00');
  const starts = did('SeekId');
  add({ end: '15:00' });
  await go(14, '14:01');
  assert.equal(did('SeekId'), starts, '時段中途新增，不會突然播放');
  clock.now = at(14, '14:59');
  await go(14, '15:00');
  assert.notEqual(d.s.state, 'Playing', '但會準時停止');
  // 從沒開始過的時段，結束時不去停止別人的音樂
  sch.remove(sch.schedules[0].id);
  add({ days: [2], end: '15:00' });
  d.set({ state: 'Playing' });
  await go(15, '15:10');
  assert.equal(d.s.state, 'Playing');
});

test('排程：待機後接續原本的播放位置', async (t) => {
  for (const config of [{}, { transport: false }]) {
    const { c, d, go, sch, add, item, clock, make } = await scheduled(t, config);
    const seen = (seconds) => until(() => c.devices.get(d.udn).queuePosition?.seconds >= seconds, `讀到 ${seconds} 秒`);
    add({ endAction: 'standby', content: { type: 'playlist', from: 'resume' } });
    await go(14, '09:00');
    assert.match(item().result.text, /^已開始播放$/, '沒有記錄時直接播放');
    d.set({ id: d.tracks[1].id, seconds: 400 });
    await seen(400);
    await sch.tick();
    assert.ok(c.settings.get('positions')[d.udn].seconds >= 400, '播放中也會存檔');
    await go(14, '17:59');
    await go(14, '18:00');
    assert.deepEqual([d.s.standby, d.s.seconds], [true, 0]);
    clock.now += 1000;
    await until(() => !c.devices.get(d.udn).queuePosition, '停止');
    await sch.tick();
    const saved = c.settings.get('positions')[d.udn];
    assert.equal(saved.uri, d.tracks[1].uri);
    assert.ok(saved.seconds >= 400 && saved.seconds < 410, String(saved.seconds));

    await go(15, '09:00', make()); // 重新啟動程式後也有效
    assert.equal(d.s.id, d.tracks[1].id);
    assert.ok(d.s.seconds >= 400 && d.s.seconds < 415, `接續位置，實際 ${d.s.seconds}`);

    // 使用者在待機後自己換了曲目：不跳轉
    await c.command(d.udn, 'setStandby', [true]);
    await until(() => c.snapshot(d.udn).standby, '待機');
    d.set({ id: d.tracks[0].id });
    await go(16, '09:00', make());
    assert.deepEqual([d.s.state, d.s.id], ['Playing', d.tracks[0].id]);
    assert.ok(d.s.seconds < 10, `從頭播放，實際 ${d.s.seconds}`);
    sch.remove(sch.schedules[0].id);
  }
});

test('排程設定會保存，損壞的項目只略過該項', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'linn-')), 'settings.json');
  const s = new Settings(file);
  s.update({ schedules: [plan(), plan({ id: 'b', name: '第二個' })], skipDates: [{ from: '2026-12-25' }], scheduleRuns: { a: { started: '2026-12-14' } } });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.schedules[0].start = '25:00';
  fs.writeFileSync(file, JSON.stringify(raw));
  const r = new Settings(file);
  assert.deepEqual(r.get('schedules').map((x) => x.name), ['第二個']);
  assert.deepEqual(r.get('skipDates'), [{ from: '2026-12-25', to: '2026-12-25' }]);
  assert.equal(r.get('scheduleRuns').a.started, '2026-12-14');
  assert.equal(r.public().schedules, undefined);
  fs.rmSync(path.dirname(file), { recursive: true });
});
