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
      setWindows: (w) => { playableWindows = w; },
      jump: jumpToSegment,
      note: noteProgress,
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
  const modeBtn = () => f.panel().children[0].children.find((el) => el.className?.includes("yt-tldw-mode"));
  assert.equal(modeBtn().tag, "button", "no <select> popup");
  assert.equal(modeBtn().dataset.value, "on");
  assert.equal(modeBtn().textContent, "On");
  for (const [value, active, adsOnly, label] of [["off", false, false, "Off"], ["ads", true, true, "Skip Ads"], ["on", true, false, "On"]]) {
    modeBtn().listeners.click({}); // On -> Off (wraps) -> Skip Ads -> On
    assert.equal(modeBtn().dataset.value, value);
    assert.equal(modeBtn().textContent, label);
    assert.equal(modeBtn()["aria-label"], `Playback mode: ${label}, tap to change`);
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
  assert.equal(details.children[0].children[0], "Ads / Sponsorships");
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
  mode.listeners.click({}); // On -> Off
  assert.equal(mode.dataset.value, "off");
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

test("genre and intensity buttons cycle in order, wrap, go back on shift, and the choice persists until Apply", () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.render();
  const pick = (name) => f.panel().children[0].children.find((el) => el["aria-label"]?.startsWith(name + ":"));
  assert.equal(pick("Genre").textContent, "Facts");
  assert.equal(pick("Genre")["aria-label"], "Genre: Facts, tap to change");
  const seen = [];
  for (let i = 0; i < 4; i++) {
    pick("Genre").listeners.click({});
    seen.push(pick("Genre").dataset.value);
  }
  assert.deepEqual(seen, ["funny", "popular", "facts", "funny"], "wraps from the last option to the first");
  pick("Genre").listeners.click({ shiftKey: true });
  assert.equal(pick("Genre").dataset.value, "facts", "shift goes back");
  pick("Genre").listeners.click({ shiftKey: true });
  assert.equal(pick("Genre").dataset.value, "popular", "backwards wraps from the first to the last");
  pick("Intensity").listeners.click({});
  assert.equal(pick("Intensity").dataset.value, "weak");
  pick("Intensity").listeners.click({});
  assert.equal(pick("Intensity").dataset.value, "aggressive");
  f.h.render(); // a re-render keeps the staged choices
  assert.equal(pick("Genre").dataset.value, "popular");
  assert.equal(pick("Intensity").dataset.value, "aggressive");
  assert.equal(f.writes.length, 0, "staged until Apply, as before");
  f.panel().listeners.click({ target: { closest: () => ({ getAttribute: () => "apply-picks" }) }, preventDefault() {}, stopPropagation() {} });
  assert.equal(f.messages.at(-1).settings.genre, "popular");
  assert.equal(f.messages.at(-1).settings.intensity, "aggressive");
});

test("genre and intensity buttons are inert unless the mode is On", () => {
  const f = fixture();
  f.h.configure(true, true);
  f.h.render();
  const g = f.panel().children[0].children.find((el) => el["aria-label"]?.startsWith("Genre:"));
  assert.equal(g.disabled, true);
  g.listeners.click({});
  assert.equal(g.dataset.value, "facts");
});

test("cycleNext wraps both ways and recovers from an unknown value", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(S.cycleNext(items, "c").id, "a");
  assert.equal(S.cycleNext(items, "a", -1).id, "c");
  assert.equal(S.cycleNext(items, "zzz").id, "a");
  assert.deepEqual(S.MODES.map((m) => m.id), ["off", "ads", "on"], "mode order unchanged");
});

test("Previous restarts the current section after 2 s, else goes to the section before; Next advances", () => {
  const f = fixture();
  f.h.configure(true, false);
  f.h.setWindows([{ start: 50, end: 60 }, { start: 100, end: 110 }, { start: 150, end: 160 }]);
  const jump = (t, dir) => { f.video.currentTime = t; f.h.note(t); f.seeks.length = 0; f.h.jump(dir); return f.seeks.at(-1); };
  assert.equal(jump(105, -1), 100.01, "5 s into section 2: restart section 2");
  assert.equal(jump(101.5, -1), 50.01, "within 2 s of section 2's start: go to section 1");
  assert.equal(jump(155, -1), 150.01, "mid section 3: restart it");
  assert.equal(jump(150.5, -1), 100.01, "start of section 3: section 2");
  assert.equal(jump(52, -1), 50.01, "start of the first section: restarts the first, never wraps");
  assert.equal(jump(55, -1), 50.01);
  assert.equal(jump(55, 1), 100.01, "next from section 1");
  assert.equal(jump(105, 1), 150.01, "next from section 2");
  assert.equal(jump(155, 1), 150.01, "next at the last section keeps the existing behaviour (stays on it)");
  assert.equal(jump(20, 1), 50.01, "before the first section: next goes to it");
  f.h.configure(true, true); // Skip Ads: section navigation is off
  assert.equal(jump(105, 1), undefined);
});
