const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
const functions = html.slice(html.indexOf('function stopScreenCapture(){'), html.indexOf('const bothButton='));
function setup({ surface = 'browser', cropError = false } = {}) {
  const calls = [], listeners = {};
  const track = {
    readyState: 'live', getSettings: () => ({ displaySurface: surface }),
    cropTo: async target => { calls.push(['crop', target]); if (cropError) throw Error('Wrong tab'); },
    stop() { this.readyState = 'ended'; calls.push(['stop']); },
    addEventListener: (name, callback) => { listeners[name] = callback; }
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const video = {
    videoWidth: 1200, videoHeight: 800, play: async () => {}, pause() {},
    requestVideoFrameCallback(callback) { queueMicrotask(callback); return 1; }, cancelVideoFrameCallback() {}
  };
  const bounds = { left: 100, top: 100, right: 700, bottom: 500, width: 600, height: 400 };
  const context = vm.createContext({
    source: { type: 'html' }, htmlCaptureMode: { value: 'screen' }, endSharing: { hidden: true },
    screenStream: null, screenVideo: null, window: { CropTarget: {} },
    CropTarget: { fromElement: async stage => stage },
    navigator: { mediaDevices: { getDisplayMedia(options) { calls.push(['share', options]); return Promise.resolve(stream); } } },
    document: { visibilityState: 'visible', createElement(tag) {
      if (tag === 'video') return video;
      return { width: 0, height: 0, getContext: () => ({ drawImage: (...args) => calls.push(['draw', ...args]) }) };
    } },
    ui: { stage: { getBoundingClientRect: () => bounds } },
    innerWidth: 1000, innerHeight: 800, setTimeout, clearTimeout,
    addEventListener() {}, status() {}
  });
  vm.runInContext(functions, context);
  return { context, calls, track, listeners, video };
}
test('all inline scripts parse', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});
test('sharing starts immediately, crops to stage, reuses stream and cleans up', async () => {
  const { context: c, calls, track } = setup();
  const pending = c.prepareScreenCapture();
  assert.equal(calls[0][0], 'share');
  assert.equal(calls[0][1].audio, false);
  await pending;
  assert.equal(calls[1][0], 'crop');
  await c.prepareScreenCapture();
  assert.equal(calls.filter(call => call[0] === 'share').length, 1);
  assert.equal(c.endSharing.hidden, false);
  c.stopScreenCapture();
  assert.equal(track.readyState, 'ended');
  assert.equal(c.screenVideo, null);
  assert.equal(c.endSharing.hidden, true);
});
test('rejects screen/window and wrong-tab captures, stopping acquired tracks', async () => {
  for (const options of [{ surface: 'monitor' }, { cropError: true }]) {
    const { context: c, track } = setup(options);
    await assert.rejects(c.prepareScreenCapture(), /Live capture could not start/);
    assert.equal(track.readyState, 'ended');
    assert.equal(c.screenStream, null);
  }
});
test('DOM and video modes never request tab sharing', async () => {
  const { context: c, calls } = setup();
  c.htmlCaptureMode.value = 'dom'; await c.prepareScreenCapture();
  c.htmlCaptureMode.value = 'screen'; c.source.type = 'video'; await c.prepareScreenCapture();
  assert.equal(calls.length, 0);
});
test('snapshot uses fresh video pixels and crops with actual stream scaling', async () => {
  const { context: c, calls, video } = setup();
  await c.prepareScreenCapture();
  const snapshot = await c.screenSnapshot();
  assert.equal(snapshot.canvas.width, 1200);
  assert.equal(calls.find(call => call[0] === 'draw')[1], video);
  const frame = { getBoundingClientRect: () => ({ left: 200, top: 150, right: 400, bottom: 450, width: 200, height: 300 }) };
  const crop = c.cropScreen(snapshot, frame);
  assert.equal(crop.width, 400); assert.equal(crop.height, 600);
  assert.deepEqual(calls.at(-1).slice(2), [200, 100, 400, 600, 0, 0, 400, 600]);
});
test('rejects hidden tabs, stopped sharing and clipped previews', async () => {
  const { context: c, track } = setup(); await c.prepareScreenCapture();
  c.document.visibilityState = 'hidden';
  await assert.rejects(c.screenSnapshot(), /Keep this tab visible/);
  c.document.visibilityState = 'visible';
  const snapshot = await c.screenSnapshot();
  assert.throws(() => c.cropScreen(snapshot, { getBoundingClientRect: () => ({ left: -10, top: 150, right: 400, bottom: 450, width: 410, height: 300 }) }), /entire preview/);
  track.readyState = 'ended'; await assert.rejects(c.screenSnapshot(), /sharing stopped/);
});
