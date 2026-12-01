"use strict";
// Plays the schedule against a fake clock and a fake <video> to check section ordering.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const S = require("../extension-firefox/lib/settings.js");

function sim({ moments, sponsors = [], start = 0, lateMs = 0, rate = 1, events = false, seekMs = 0, resetAfter = null, userScrub = false, adsOnly = false, maxSteps = 60000 }) {
  let now = 1000000;
  const timers = [];
  const seeks = [];
  const handlers = {};
  class FakeVideo {}
  const video = Object.assign(new FakeVideo(), { currentTime: start, playbackRate: rate, duration: 300, paused: false, pause() { this.paused = true; }, play: async () => {}, seeking: false });
  class FakeDate extends Date { static now() { return now; } }
  const ctx = {
    self: { YtTldwSettings: S }, location: { hostname: "www.youtube.com" },
    browser: {
      runtime: { onMessage: { addListener() {} }, sendMessage: async () => {} },
      storage: { local: { set: async () => {} }, onChanged: { addListener() {} } },
    },
    YtTldwQueuePlayback: { isActive: () => false, hold: () => false, ready() {}, prepare() {}, done() {} },
    TldwPreviewBar: class { set() {} clear() {} },
    window: { addEventListener() {} },
    document: { addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); }, createElement: () => ({ dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}, contains: () => true }), getElementById: () => null },
    Date: FakeDate, HTMLVideoElement: FakeVideo,
    setTimeout: (fn, ms) => { const t = { fn, at: now + (ms || 0) + lateMs, live: true }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.live = false; },
    setInterval: () => 0, clearInterval() {},
    performance: { now: () => now },
  };
  let source = fs.readFileSync(require.resolve("../extension-firefox/content.js"), "utf8");
  source = source.replace("  init();", `
    getVideoEl = () => testVideo;
    getVideoIdFromUrl = () => 'vid';
    highlightMomentsPanel = renderMomentsPanel = updateBtnUi = () => {};
    debugPush = (e) => { if (globalThis.__dbg) console.log("DBG", JSON.stringify(e)); };
    syncWatchPartyChrome = () => false;
    isAdPlaying = () => false;
    setCurrentTime = (v, time) => { saveSeek(time); if (typeof noteProgress === "function") noteProgress(time); v.currentTime = time; v.seeking = true; kickSeeked(); };
    globalThis.harness = {
      load() {
        enabled = true; active = true; adsOnly = testAds; autoJump = true;
        playableWindows = buildWindows(testMoments, testSponsors);
        return playableWindows.map((w) => [w.start, w.end]);
      },
      schedule: startSchedule,
      sponsorSkips: () => sponsorSkips.map((x) => [x.start, x.end, x.category]),
      bind: bindVideoListeners,
      markUserSeek: () => { userSeekInputAt = Date.now(); },
    };
  `);
  ctx.testVideo = video;
  ctx.__dbg = !!process.env.DBG;
  ctx.console = console;
  ctx.testMoments = moments;
  ctx.testSponsors = sponsors;
  ctx.testAds = adsOnly;
  ctx.saveSeek = (t) => seeks.push(t);
  // A real seek fires "seeked", which re-enters the scheduler.
  ctx.kickSeeked = () => timers.push({ fn: () => { video.seeking = false; if (events) fire("seeked"); else ctx.harness.schedule(); }, at: now + (events ? seekMs : 5), live: true });
  const fire = (type) => (handlers[type] || []).forEach((fn) => fn({ target: video, isTrusted: false }));
  vm.runInNewContext(source, ctx);
  ctx.markUserSeek = () => ctx.harness.markUserSeek();
  const windows = ctx.harness.load();
  if (events) ctx.harness.bind();
  ctx.harness.schedule();
  // Advance the clock in 10 ms steps; the video plays in real time unless paused.
  const visited = [];
  let didReset = false;
  for (let i = 0; i < maxSteps && !video.paused; i++) {
    now += 10;
    if (!video.seeking) video.currentTime += 0.01 * rate;
    if (resetAfter != null && !didReset && video.currentTime >= resetAfter) {
      // The player drops the playhead to the start (stalled/reloaded stream) and resumes playing.
      didReset = true;
      video.currentTime = 0.5;
      if (userScrub) ctx.markUserSeek();
      fire("playing");
    }
    if (events && i % 25 === 0) fire("timeupdate");
    for (const t of timers.filter((x) => x.live && x.at <= now)) { t.live = false; t.fn(); }
    const last = visited[visited.length - 1];
    const idx = windows.findIndex(([s, e]) => video.currentTime >= s && video.currentTime < e);
    if (idx >= 0 && idx !== last) visited.push(idx);
  }
  return { visited, seeks, video, windows, didReset, skips: ctx.harness.sponsorSkips() };
}

test("three moments play in order and then stop", () => {
  const r = sim({ moments: [{ start: 50, end: 60 }, { start: 100, end: 110 }, { start: 150, end: 160 }] });
  assert.deepEqual(Array.from(r.visited), [0, 1, 2], JSON.stringify(r.seeks));
  assert.ok(r.video.paused);
});

test("late timers on a slow phone do not skip or restart sections", () => {
  const r = sim({ moments: [{ start: 50, end: 60 }, { start: 100, end: 110 }, { start: 150, end: 160 }], lateMs: 400 });
  assert.deepEqual(Array.from(r.visited), [0, 1, 2], JSON.stringify(r.seeks));
});

test("a sponsor inside a middle moment still advances through every piece in order", () => {
  const r = sim({
    moments: [{ start: 50, end: 60 }, { start: 100, end: 120 }, { start: 150, end: 160 }],
    sponsors: [{ start: 105, end: 112, category: "sponsor" }],
  });
  assert.deepEqual(Array.from(r.visited), Array.from(r.windows, (_, i) => i), JSON.stringify(r.seeks));
});

const FOUR = [{ start: 20, end: 30 }, { start: 100, end: 110 }, { start: 150, end: 160 }, { start: 200, end: 210 }];

test("player resetting the playhead to the start mid-video resumes instead of replaying the first moment", () => {
  const r = sim({ moments: FOUR, events: true, seekMs: 150, resetAfter: 102 });
  assert.ok(r.didReset);
  assert.deepEqual(Array.from(r.visited), [0, 1, 2, 3], "no jump back to index 0 after finishing a later moment: " + JSON.stringify(r.seeks));
});

test("reset right after finishing a non-first moment advances, not back to the first", () => {
  const r = sim({ moments: FOUR, events: true, seekMs: 150, resetAfter: 160.5 });
  assert.ok(r.didReset);
  assert.deepEqual(Array.from(r.visited), [0, 1, 2, 3], JSON.stringify(r.seeks));
});

test("a user scrub back to the start is respected (not mistaken for a player reset)", () => {
  const r = sim({ moments: FOUR, events: true, seekMs: 150, resetAfter: 102, userScrub: true });
  assert.ok(r.didReset);
  assert.equal(r.visited.filter((i) => i === 0).length, 2, "user rewound, so the first moment plays again: " + JSON.stringify(r.visited));
  assert.deepEqual(Array.from(r.visited.slice(-3)), [1, 2, 3]);
});

// --- intro sequences / title cards are treated exactly like ads ---
const TWO = [{ start: 50, end: 60 }, { start: 100, end: 110 }];
const plain = (a) => JSON.parse(JSON.stringify(a));

test("an intro segment is skipped like a sponsor: same seeks, same windows", () => {
  const intro = sim({ moments: TWO, sponsors: [{ start: 0, end: 12, category: "intro" }] });
  const ad = sim({ moments: TWO, sponsors: [{ start: 0, end: 12, category: "sponsor" }] });
  assert.deepEqual(plain(intro.seeks), plain(ad.seeks));
  assert.deepEqual(plain(intro.visited), [0, 1]);
  assert.deepEqual(plain(intro.skips), [[0, 12, "intro"]]);
});

test("a moment overlapping an intro at 0:00 is trimmed to start after it, as for an ad", () => {
  for (const category of ["intro", "sponsor"]) {
    const r = sim({ moments: [{ start: 0, end: 20 }, { start: 60, end: 70 }], sponsors: [{ start: 0, end: 8, category }], maxSteps: 500 });
    assert.deepEqual(plain(r.windows), [[8, 20], [60, 70]], category);
  }
  // an intro that swallows a whole moment removes it (same as an ad): no playable moment left to start
  const gone = sim({ moments: [{ start: 1, end: 6 }, { start: 60, end: 70 }], sponsors: [{ start: 0, end: 8, category: "intro" }], maxSteps: 500 });
  assert.deepEqual(plain(gone.windows), [[60, 70]]);
});

test("an ad directly followed by an intro is skipped in one go, in order", () => {
  const r = sim({ moments: [{ start: 30, end: 40 }], sponsors: [{ start: 0, end: 5, category: "sponsor" }, { start: 5, end: 12, category: "intro" }] });
  assert.deepEqual(plain(r.visited), [0]);
  assert.ok(r.seeks[0] >= 30 - 0.001 && r.seeks[0] < 31, "jumps over both to the first moment: " + JSON.stringify(r.seeks));
});

test("Skip Ads mode skips an intro (and sponsors) but not interaction reminders", () => {
  const r = sim({ moments: [], adsOnly: true, maxSteps: 3000, sponsors: [
    { start: 0, end: 12, category: "intro" }, { start: 20, end: 25, category: "interaction" }, { start: 26, end: 28, category: "selfpromo" },
  ] });
  assert.deepEqual(plain(r.skips).map((x) => x[2]).sort(), ["intro", "selfpromo"]);
  assert.ok(r.seeks.some((t) => Math.abs(t - 12.01) < 0.01), "intro skipped to its end: " + JSON.stringify(r.seeks));
  assert.ok(!r.seeks.some((t) => t > 20 && t < 25.5), "interaction reminder plays");
});

test("outro, preview and music_offtopic are not skipped", () => {
  const r = sim({ moments: TWO, maxSteps: 500, sponsors: ["outro", "preview", "music_offtopic"].map((category, i) => ({ start: 10 * i, end: 10 * i + 5, category })) });
  assert.deepEqual(plain(r.skips), []);
});
