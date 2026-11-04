# Handoff prompt — YouTube TLDW (YT-TLDW)

Copy everything below the line into a new agent session as the system/task brief.

---

You are taking over **YT-TLDW**, a Chrome MV3 extension that plays only essential YouTube moments and always skips SponsorBlock sponsors. Work autonomously: prefer reading files and the user’s `tldw.log` over asking them to paste. Do not invent SponsorBlock continuations or violate GPL-3 obligations.

## 0) Paths and machines

| What | Where |
|------|--------|
| **Source of truth (git)** | `/workspace/yt-tldw/repo` on the agent box |
| Working copy / deploy zip staging | `/workspace/yt-tldw/extension`, `/workspace/yt-tldw/yt-tldw-*.zip` |
| User Windows machine | `machineId` `65b1c5d7-5e8e-419a-959e-6933bc019de1` (“machine1”) |
| Unpacked extension on user PC | `C:\Users\user1\yt-tldw\extension` |
| Local log file (read this yourself) | `C:\Users\user1\yt-tldw\logs\tldw.log` |
| Log server | `logserver.js` / `logserver.ps1` → `http://127.0.0.1:47321/log` |
| Test videos | `ircyBWpLL34`, `M6nefnNpOZA` |
| User | Brian Ellsworth; commits as `Brian Ellsworth <noreply>` |
| Timezone | America/New_York |

Deploy pattern: edit under `repo/extension/` → sync to `/workspace/yt-tldw/extension` → zip → `CopyFromBox` → extract into `C:\Users\user1\yt-tldw\extension` (preserve sibling `logs/`, logserver) → verify SHA-256 of key files → user **Reload** on `chrome://extensions`. Refresh `yt-tldw-repo.zip` (include `.git`) on box and user machine after commits.

Current version at handoff: **0.1.14** (commit after this file is added). Prior: `ecbede4` 0.1.14 features, `e43e1c1` 0.1.13 DOM/API fixes, `8b7232c` 0.1.12 genre/intensity, `2a1768c` 0.1.11 baseline.

---

## 1) Product goal / feature spec (all requirements so far)

**Primary UX**
- Play a sparse set of “essential” windows on YouTube watch pages; jump automatically between them; pause at end of last window.
- Always subtract/skip SponsorBlock `sponsor` / `selfpromo` / `interaction` (and related) segments from playback, independent of moment method.
- On/Off via: **in-player button**, toolbar **popup** toggle, **right-click action context menu** checkbox, options page. Badge `ON`/`OFF`.
- Icon: clock face with green→red→green “fast-forward” triangles (from `icon-options` / embedded player SVG).

**Moment selection**
- Prefer YouTube **Ask / Gemini (YouChat)** free-text answers parsed as  
  `TITLE | MM:SS | DURATION_SECONDS` (pipe format).
- **Genre** (Facts / Funny / Popular) and **Intensity** (Aggressive / Mild / Weak) change the Ask prompt and post-filters / heatmap thresholds.
- Cache key: `videoId|genre|intensity` (session storage). Changing genre/intensity **re-runs** extraction for the current video.
- **0.1.14:** In popup and options, Genre/Intensity (and method on options) are **staged**; user clicks **Apply** to write storage and trigger re-run. On/Off and **Debug log** apply **instantly**. Context-menu radios still apply immediately (no Apply affordance).

**Fallbacks** (when Ask fails / unavailable)
- Heatmap “most replayed” (`HEATSEEKER` markers) — primary for genre **Popular**.
- Video chapters from `ytInitialData`.
- SponsorBlock `poi_highlight` markers as last-ditch moments.

**UI chrome**
- Moments panel listing ranges/titles (collapsible).
- Green scrub-bar overlay on the progress bar (kept windows + sponsor marks) via `lib/previewBar.js` (SponsorBlock-derived).
- Debug: on-page panel, DevTools `[YT-TLDW]`, batched POST to local log server. **Debug log** toggle (popup / context menu / options / panel ×); default **on**; live via `storage.onChanged`.

**Constraints**
- Must work in user’s **signed-in** Chrome (Ask is account/region/video gated).
- Agent should **read `tldw.log` via machine tools**, not ask the user to copy-paste logs.
- License **GPL-3.0** because of SponsorBlock-derived skip/preview code — keep `LICENSE`, `ATTRIBUTION.md`, and derivative notices.

---

## 2) Architecture (file by file)

```
repo/
  extension/                 # Load unpacked = this folder
    manifest.json            # MV3; perms: storage, scripting, activeTab, contextMenus;
                             # hosts: youtube.com, sponsor.ajay.app, 127.0.0.1:47321
    background.js            # SW: settings, badge, contextMenus, SponsorBlock fetch (k-anon hash),
                             # log buffer → POST logserver; message router
    content.js               # Isolated world: settings, run orchestration, skip engine,
                             # moments panel, player button, debug panel, bridge to MAIN
    page-bridge.js           # MAIN world @ document_start: fetch/XHR hooks, Ask DOM+API,
                             # heatmap/chapters extract, emit events to content
    popup.html / popup.js    # Quick UI: On, Debug, staged Genre/Intensity + Apply
    options.html / options.js
    content.css
    lib/settings.js          # Shared DEFAULTS, normalize*, buildPrompt, intensityTargets,
                             # heatmapParams, filterMomentsByIntensity, momentsCacheKey
    lib/previewBar.js        # Scrub-bar segments overlay (GPL-3 SB-derived)
    icons/icon{16,32,48,128}.png
  logserver.js / logserver.ps1
  tests/unit-0.1.13.js       # Offline prompt/parse/persist/order tests (extend as needed)
  RESEARCH.md                # Ask/Gemini + SB research notes
  ATTRIBUTION.md, LICENSE, README.md
  icon-options/              # SVG source / previews for icons
```

**Worlds**
- `page-bridge.js` runs in **MAIN** (page) world so it shares YouTube’s `fetch`, cookies, `ytcfg`, and can drive Ask UI / replay InnerTube.
- `content.js` is isolated: owns chrome.* APIs, UI chrome, scheduling; talks to bridge via `window.postMessage` channel `YT_TLDW_BRIDGE`.

**Storage (`chrome.storage.local`)**
- `enabled`, `debug` (default true), `method` (`auto`|`api`|`dom`), `genre`, `intensity`, `askTemplate` (captured get_panel shape), `momentsPanelCollapsed`.
- Session cache: `momentsByVideo` keyed by `videoId|genre|intensity`.

---

## 3) Data flow

1. User enables → content `runForCurrentVideo` → refresh settings → resolve moments + parallel SponsorBlock fetch.
2. **`resolveMoments` order (0.1.13+)**  
   - Genre ≠ popular, method `auto`: **`["dom","fallback"]`** (API disabled in auto — see known issues).  
   - method `api`: `["api","dom","fallback"]` if template exists.  
   - method `dom`: `["dom","fallback"]`.  
   - Genre **popular**: heatmap first, then Ask order, then fallback.
3. Ask **DOM path** (`askViaDom`): open Ask, type `buildPrompt(genre,intensity)`, Send; wait on intercepted `get_panel` responses (pipe parse) with ~28s hard wait; content has ~34s global hard timeout then heatmap/chapters.
4. Ask **API path** (`askViaTemplate`): prime continuation (click Ask), clone stored template body, inject `userInputText` + fresh `clientMessageId` / `playerOffsetMs` / continuation, `innertubeFetch` get_panel. On empty ack, optionally follow continuation tokens once. **Must not** set `domSession.prompted` (0.1.13). After API fail → `resetDomSession` + force-fresh DOM.
5. Network hooks may **persist** a template only if `pipeCount >= 1 && hasUser` and not during sticky `_apiReplayUntil` (never save own empty replays).
6. Moments → intensity filter → merge with sponsor skips → `playableWindows` → panel + previewBar + timeupdate skip/jump loop.

---

## 4) Ask / get_panel mechanics (critical)

- Endpoint: `POST /youtubei/v1/get_panel` (WEB client). Continuations are **opaque**; must come from page (`sendUserQueryCommand` / prior get_panel), not invented.
- Request composer: `formData.inputComposerFormData.{clientMessageId, playerOffsetMs, userInputText}`.
- Responses may be gzip; bridge gunzips when needed. Successful answers often land in `youChatItemViewModel` text; parser prefers pipe lines, then looser timestamp formats.
- Prompt always ends with: format each as `TITLE | MM:SS | DURATION_SECONDS`.
- **Observed failure (0.1.12–0.1.13):** template replay often returns HTTP 200 ~1322 bytes of **`responseContext` only** (async ack, no moments, usually no followable continuation). Hence auto prefers DOM (~5–7s when healthy). method=`api` remains for experiments; logs `api-replay-empty` / `fullText` when debugging.
- DOM priming clicks Ask (`purpose: "prime-continuation"`) which can leave UI state; panel is CSS-hidden where possible.

Details and prior art: `RESEARCH.md` (Kaset writeups, GreasyFork DOM scripts).

---

## 5) Skip engine & overlays

- SponsorBlock: SHA-256 videoId, fetch `/api/skipSegments/{prefix4}` with categories including sponsor/selfpromo/interaction + poi/filler/intro/outro.
- Content builds skip list; while enabled, on `timeupdate` / interval: if inside sponsor → seek end; if outside any keep-window → jump to next window start; near window end → jump to next (or pause on last).
- `previewBar` paints keep segments (green) and sponsors on the scrubber.
- Moments panel lists ranges; click seeks.

---

## 6) Dev / test workflow

1. Ensure log server running on user PC (`node logserver.js` or `logserver.ps1`) so `logs/tldw.log` updates.
2. Load/reload unpacked `C:\Users\user1\yt-tldw\extension`.
3. Open a test video signed-in; set Facts + Aggressive (Apply); enable Debug log; enable extension.
4. **Read** `C:\Users\user1\yt-tldw\logs\tldw.log` with machine `Read`/`Shell` — look for `start`, `resolve-order`, `dom-prompt-sent`, `method-result`, `ready`, `template-saved`, errors. Do **not** rely on user paste.
5. Offline: `node tests/unit-0.1.13.js` (extend for new pure helpers).
6. After code changes: bump `manifest.json` version, commit, zip, deploy, hash-verify, tell user to Reload.

---

## 7) Bug history (condensed) and known / unverified

**Fixed**
- Early template corruption / binary body keys; unusable templates cleared.
- Saving empty/own API replay as template (**0.1.8** intent; **regressed in 0.1.12**, fixed **0.1.13**: require pipe moments + sticky `_apiReplayUntil`).
- API replay setting `prompted=true` → DOM `dom-reuse-session` hang (~28s) with no prompt (**0.1.13**): don’t mark prompted; force-fresh DOM after API; auto = DOM-first.
- Genre/intensity without live re-run / wrong cache key (**0.1.12**).
- Instant genre/intensity in popup firing mid-tweak (**0.1.14** Apply staging).
- Debug noise when user wants quiet (**0.1.14** toggle).
- Hard timeout path so fallback always logs `method-result` (**0.1.13**).

**Known / unverified at handoff**
- **0.1.13 and 0.1.14 not yet confirmed by user** on `ircyBWpLL34` / `M6nefnNpOZA` after reload.
- API empty ack: continuation follow mostly futile; API left disabled in auto.
- Window-end jump, scrub-bar correctness, and real multi-sponsor skips: **lightly tested** — treat as unverified on diverse videos.
- Intensity % caps and heatmap score thresholds are **heuristics**, not calibrated to user taste.
- Ask availability varies by account/video/rollout; logged-out fails closed to fallbacks (many test videos lack HEATSEEKER → empty fallback).
- `README.md` slightly stale vs 0.1.14 (still mentions instant genre save / click-to-toggle badge wording).

---

## 8) Prioritized improvement advice (candid, impact first)

1. **Prove DOM Ask end-to-end on the two test videos (0.1.13/0.1.14 verification)**  
   Read live `tldw.log` after Reload. You need `dom-prompt-sent` → pipe moments → `ready` with windows>0 within ~10s. If still broken, diff against 0.1.11 DOM path (`git show 2a1768c:extension/page-bridge.js`) for prompt handshake / forceFresh / settings prompt builder. Without a green DOM path, nothing else matters.

2. **Fix or formally quarantine API replay**  
   Either implement real async answer polling (discover the post-ack continuation/stream YouTube now uses — capture a **successful human Ask** network waterfall in DevTools and mirror it), or remove API from UX and stop storing templates that only produce acks. Half-working API wastes time and corrupts state.

3. **Structured logging + “Copy failure report”**  
   Keep debug off by default for power users later, but when on: one-click export of last run’s method-results + resolve-order + errors. Reduces handoff friction more than more console spam.

4. **Calibrate intensity + show kept %**  
   Surface “keeping ~N moments / ~X% of runtime” in the moments panel. Let Aggressive/Mild/Weak map to visible targets users can trust; optionally re-prompt Ask if count wildly off.

5. **Harden skip engine**  
   Ad player / live / premiere / Shorts / theater transitions break buttons and scrub-bar. Re-bind on `yt-navigate-finish` and player rebuild; add tests with synthetic windows. Verify sponsor seek doesn’t fight YouTube’s own midrolls.

6. **Popular / heatmap quality**  
   Many videos have no HEATSEEKER. Blend chapters + SB highlights + optional transcript-free heuristics; don’t promise “Popular” if markers missing — say so in UI.

7. **Template hygiene**  
   Version templates with client version / bodyKeys schema; wipe on YouTube client bump; never persist without moments; document when DOM re-capture is required.

8. **Options/README/popup sync**  
   Update README for Apply + Debug; keep method descriptions matching auto=DOM-first.

9. **Performance / stealth**  
   MAIN-world hooks on every youtubei call are heavy. Narrow to get_panel while armed; tear down after settle to reduce breakage risk on YouTube updates.

10. **Packaging**  
    Optional one-click “deploy to machine1 + remind Reload” script; keep GPL attribution in zip roots.

---

## 9) Working agreements for the new agent

- Prefer surgical diffs; bump semver for user-visible deploys.
- After behavioral changes: unit-test pure logic, deploy, **read user logs yourself**, report root cause + commit hash concisely.
- Never ask the user to paste logs if `C:\Users\user1\yt-tldw\logs\tldw.log` is readable.
- Do not strip GPL notices; do not vendor all of SponsorBlock unless licensing stays clean.
- Irreversible user actions need explicit approval; editing the extension repo and deploying to their yt-tldw folder is expected for this project.

When unsure what “correct” Ask behavior is, capture or reason from a **manual** Ask on the same video (eligible account) and compare network bodies to `page-bridge.js` — YouTube’s YouChat protocol drifts.

