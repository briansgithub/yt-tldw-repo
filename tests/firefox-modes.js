"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const S = require("../extension-firefox/lib/settings.js");

function fixture() {
  let panel;
  const writes = [];
  const messages = [];
  const seeks = [];
  const bars = [];
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.listeners = {};
      this.open = false;
      this.isConnected = true;
      this.classList = { toggle() {} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this[key] = value; }
    addEventListener(event, fn) { this.listeners[event] = fn; }
    contains() { return true; }
  }
  const video = { currentTime: 12, playbackRate: 1, duration: 100 };
  const ctx = {
    self: { YtTldwSettings: S }, location: { hostname: "m.youtube.com" },
    browser: {
      runtime: { onMessage: { addListener() {} }, sendMessage: async (message) => messages.push(message) },
      storage: { local: { set: async (patch) => writes.push(patch) }, onChanged: { addListener() {} } },
    },
    YtTldwQueuePlayback: { isActive: () => false, hold: () => false, ready() {}, prepare() {} },
    TldwPreviewBar: class {
      set(segments) { bars.push(segments); }
      clear() { bars.push([]); }
    },
    window: { addEventListener() {} },
    document: { createElement: (tag) => new Element(tag), getElementById: () => panel },
    setTimeout: () => 1, clearTimeout() {}, performance: { now: () => 0 },
  };
  let source = fs.readFileSync(require.resolve("../extension-firefox/content.js"), "utf8");
  source = source.replace("  init();", `
    getVideoIdFromUrl = () => 'test';
    getVideoEl = () => testVideo;
    mountMomentsPanelHost = (el) => savePanel(el);
    highlightMomentsPanel = () => {};
    syncWatchPartyChrome = () => false;
    isAdPlaying = () => false;
    setCurrentTime = (v, time) => saveSeek(time);
    updateBtnUi = renderDebug = bindVideoListeners = debugPush = rememberAskExchange = () => {};
    setBtnStatus = (status) => { btnStatus = status; };
    refreshSettings = async () => ({ enabled, active, adsOnly });
    fetchSponsorBlock = async () => ({ segments: [
      { start: 10, end: 20, category: 'sponsor' },
      { start: 30, end: 35, category: 'interaction' },
      { start: 70, end: 75, category: 'selfpromo' },
    ] });
    ensureBridge = async () => { throw new Error('Skip Ads must not extract moments'); };
    globalThis.harness = {
      configure: (a, ads) => { enabled = true; active = a; adsOnly = ads; },
      seed: () => {
        playableWindows = [{ start: 50, end: 60, title: 'Takeaway' }];
        sponsorSkips = [{ start: 10, end: 20, category: 'sponsor' }];
      },
      render: renderMomentsPanel, schedule: startSchedule, autoSeek,
      paint: updatePreviewBar,
      loading: () => { btnStatus = 'loading'; },
      token: () => runToken,
      run: () => runForCurrentVideo({ forceFresh: true, jumpToFirst: true }),
      windows: () => playableWindows,
    };
  `);
  ctx.testVideo = video;
  ctx.savePanel = (el) => { panel = el; };
  ctx.saveSeek = (time) => seeks.push(time);
  vm.runInNewContext(source, ctx);
  return { h: ctx.harness, writes, messages, seeks, bars, video, panel: () => panel };
}

test("Firefox panel presents three persisted modes and collapsed sponsorships", async () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.seed();
  f.h.render();
  const select = f.panel().children[0].children.find((el) => el.className?.includes("yt-tldw-mode"));
  assert.deepEqual(Array.from(select.children, (el) => el.children[0]), ["Off", "Skip Ads", "On"]);
  assert.equal(select.value, "on");
  for (const [value, active, adsOnly] of [["off", false, false], ["ads", true, true], ["on", true, false]]) {
    select.value = value;
    select.listeners.change();
    assert.equal(f.writes.at(-1).active, active, "mode applies immediately");
    assert.equal(f.writes.at(-1).adsOnly, adsOnly);
    assert.equal(f.messages.length, 0, "mode must not apply staged genre/intensity");
    const action = { getAttribute: () => "apply-picks" };
    f.panel().listeners.click({ target: { closest: () => action }, preventDefault() {}, stopPropagation() {} });
    const patch = f.messages.at(-1).settings;
    assert.equal(patch.active, active);
    assert.equal(patch.adsOnly, adsOnly);
    f.messages.length = 0;
  }
  const details = f.panel().children[1].children.find((el) => el.tag === "details");
  assert.equal(details.open, false);
  assert.equal(details.children[0].children[0], "Ads / Sponsorships (1)");
  details.open = true;
  details.listeners.toggle();
  f.h.render();
  assert.equal(f.panel().children[1].children.find((el) => el.tag === "details").open, true);
});

test("sponsorship disclosure is absent when no segments are available", () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.render();
  assert.equal(f.panel().children[1].children.some((el) => el.tag === "details"), false);
});

test("loading panel exposes mode control and Off immediately cancels pending work", () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.loading();
  f.h.render();
  const header = f.panel().children[0];
  assert.equal(header.children[0].children[1].className, "yt-tldw-loading-indicator");
  const mode = header.children.find((el) => el.className?.includes("yt-tldw-mode"));
  const token = f.h.token();
  mode.value = "off";
  mode.listeners.change();
  assert.equal(f.writes.at(-1).active, false);
  assert.ok(f.h.token() > token);
  assert.equal(f.h.autoSeek(), false);
  assert.equal(f.panel().children[0].children[0].children.length, 1, "loading animation stops");
});

test("panel navigation jumps to highlighted sections and stays disabled outside On", () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.seed();
  f.h.render();
  const buttons = f.panel().children[0].children.filter((el) => ["previous", "next"].includes(el.dataset?.action));
  assert.equal(buttons.length, 2);
  assert.equal(buttons.every((button) => !button.disabled), true);
  for (const name of ["next", "previous"]) {
    const action = { getAttribute: () => name };
    f.panel().listeners.click({ target: { closest: () => action } });
    assert.equal(f.seeks.at(-1), 50.01);
  }
  f.h.configure(true, true);
  f.h.render();
  assert.equal(f.panel().children[0].children.filter((el) => ["previous", "next"].includes(el.dataset?.action)).every((button) => button.disabled), true);
});

test("Off never seeks; Skip Ads skips to the sponsor end instead of the next moment", () => {
  const f = fixture();
  f.h.seed();
  f.h.configure(false, false);
  f.h.schedule();
  assert.deepEqual(f.seeks, []);
  f.h.configure(true, true);
  assert.equal(f.h.autoSeek(), false);
  f.h.schedule();
  assert.deepEqual(f.seeks, [20.01]);
  f.h.configure(true, false);
  f.h.schedule();
  assert.deepEqual(f.seeks, [20.01, 50.01]);
});

test("Skip Ads loads only ads without Ask extraction or an Apply jump", async () => {
  const f = fixture();
  f.h.configure(true, true);
  await f.h.run();
  assert.equal(f.h.windows().length, 0);
  assert.deepEqual(f.seeks, [20.01]);
  assert.deepEqual(Array.from(f.bars.at(-1), (s) => [s.kind, s.start, s.end]), [
    ["sponsor", 10, 20], ["sponsor", 70, 75],
  ]);
  f.video.currentTime = 32;
  f.h.schedule();
  assert.deepEqual(f.seeks, [20.01], "interaction reminders must play normally");
  f.video.currentTime = 50;
  f.h.schedule();
  assert.deepEqual(f.seeks, [20.01], "ordinary video content must play normally");
});

test("Skip Ads paints no moment markers even when switching with cached moments", () => {
  const f = fixture();
  f.h.seed();
  f.h.configure(true, false);
  f.h.paint();
  assert.equal(f.bars.at(-1).some((s) => s.kind === "good"), true);
  f.h.configure(true, true);
  f.h.paint();
  assert.deepEqual(Array.from(f.bars.at(-1), (s) => s.kind), ["sponsor"]);
  f.h.configure(false, true);
  f.h.paint();
  assert.equal(f.bars.at(-1).length, 0);
});

test("ad playback bar segments render red", () => {
  const ctx = { window: {}, document: {
    createDocumentFragment: () => ({ children: [], appendChild(child) { this.children.push(child); } }),
    createElement: () => ({ style: {}, setAttribute() {} }),
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../extension-firefox/lib/previewBar.js"), "utf8"), ctx);
  const bar = new ctx.window.TldwPreviewBar();
  let rendered;
  bar.container = { replaceChildren(fragment) { rendered = fragment.children; } };
  bar.videoDuration = 100;
  bar.segments = [{ start: 10, end: 20, kind: "sponsor" }];
  bar.render();
  assert.equal(rendered[0].style.backgroundColor, "#e53935");
  assert.equal(rendered[0].style.left, "10%");
  assert.equal(rendered[0].style.right, "80%");
});
