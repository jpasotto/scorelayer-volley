# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Deployment

Push to `main` — GitHub Actions (`.github/workflows/deploy.yml`) automatically deploys the entire repo root to GitHub Pages. There is no build step.

To preview locally, serve the root directory with any static file server:
```bash
python3 -m http.server 8080
```

## Tests

Tier-1 unit tests guard the export pipeline (YouTube chapters, CSV, SRT, FCPXML, ASS, Highlights SRT) against regression. They live in `tests/` and run on Node 20+ built-ins only — no `package.json`, no install step, no toolchain.

```bash
node --test tests/*.test.mjs
```

The harness (`tests/harness.mjs`) reads `index.html`, slices the region between the `// EXPORTERS_BEGIN` and `// EXPORTERS_END` sentinel comments, and evaluates it in a `vm` context with stubbed `window`/`document`/`localStorage`/`firebase`. Exported pure functions are then imported into `tests/exports.test.mjs` (15 tests covering chapter generation, CSV escaping, SRT formatting, and time helpers).

`tests/wakelock.test.mjs` covers the spectator wake-lock controller.

`tests/autosave.test.mjs` covers autosave during the warm-up (a synced match with no points must survive a reload, also before Start Match).

`tests/warmup.test.mjs` covers the warm-up set (labels, set score, tie-break target, overlay set break, CSV round trip).

`tests/livesync.test.mjs` covers the Live Share timeout/retry behaviour of `withTimeout` and `initFirebase` against a stubbed `firebase` (issue #63).

Fixtures live under `tests/fixtures/`. CI runs the suite on every PR via `.github/workflows/test.yml`.

## Architecture

The entire application is a **single `index.html` file** with no build toolchain, no npm, and no backend.

**Runtime dependencies (all CDN):**
- React 18 (UMD build) + Babel Standalone — JSX is transpiled in-browser at runtime via `<script type="text/babel">`
- `mp4-muxer` (ES module via jsdelivr) — imported via `<script type="module">` and exposed as `window.Mp4Muxer` so Babel-transpiled code can access it

**Structure inside `index.html`:**
1. `<style>` block — all CSS using CSS custom properties defined on `:root`
2. `<script type="module">` — imports `mp4-muxer` and attaches it to `window`
3. `<script>` (vanilla JS) — constants, pure helper functions, export generators, LocalStorage autosave utilities
4. `<script type="text/babel">` — all React components and app state

**State management:** Single `useState` object (`createInitialState()`) in the root `App` component. No external state library. Match state is autosaved to `localStorage` under the key `scorelayer_match_autosave` after every point.

**Screens:** Controlled by a `screen` state variable with values from the `SCREEN` constant (`setup`, `match`, `csv_import`).

**Export formats generated client-side:**
- **SRT** — standard subtitle captions for Final Cut Pro
- **FCPXML** — native FCP timeline with positioned title clips (hardcoded 25 fps, 1920×1080)
- **ASS** — Advanced SubStation Alpha subtitles with positioned score + info rows
- **CSV** — point log with wall-clock time, video offset, set/match state
- **MP4 chroma key** — green-screen overlay generated in-browser using the WebCodecs API + `mp4-muxer`

**Volleyball rules (constants at top of script block):**
- `POINTS_TO_WIN_SET = 25`, `POINTS_TO_WIN_TIEBREAK = 15`, `SETS_TO_WIN_MATCH = 3`, `MIN_LEAD = 2`

**Sync mechanism:** The "Sync" button records `Date.now()` as `syncTimestamp`. All export timestamps are computed as `pointLog[i].timestamp - syncTimestamp`, so exports are relative to whenever the user pressed Sync (typically at video recording start or first serve).

## Live Share

Live Share is built into `index.html`. With Firebase configured, a scorekeeper can publish a match to a Firebase Realtime Database; spectators load the same page via `?m={matchId}` and see scoreboard updates in real time, plus submit parent highlights from the bleachers.

**Roles** (`state.role`):
- `solo` — default, no network writes.
- `scorekeeper` — created by clicking **Share live** in the MATCH header; writes to RTDB.
- `spectator` — entered automatically when the URL contains `?m={matchId}`; read-only scoreboard plus a parent-highlight submission form.

**Backend:** Firebase Realtime Database, anonymous auth, Spark free tier. Configure once by editing `FIREBASE_CONFIG` near the top of `index.html` with your project's web config. With an empty `databaseURL` the Share UI auto-hides and the app behaves identically to solo.

**RTDB tree** (`/matches/{matchId}`):
- `meta/` — scorekeeper-only writes; teamA, teamB, syncTimestamp, scoreboard mirror, `scorekeeperUid`.
- `points/` — append-only; same shape as the local `pointLog` entries (corrections written as new entries with `correction:true`).
- `parentHighlights/{pushId}` — any signed-in user appends `{ name?, note?, tag?, quick, snapshot?, clientTimestamp, serverTimestamp, deleted }`. `tag` is one of `ace|block|kill|dig|set|error` (optional one-tap category). `quick:true` marks note-less one-tap submissions. `snapshot` freezes the live score (`pointsA, pointsB, setsA, setsB, setNum`) at submission time so the feed and the in-video overlay can show "S2 14–12" without depending on later corrections. Scorekeeper alone can flip `deleted:true` to hide an entry.

**Security rules:** see `firebase-rules.json`. Paste into the Firebase console under Realtime Database ▸ Rules. They restrict `meta/` and `points/` writes to the scorekeeper UID, cap parent notes at 140 chars and names at 40 chars, and only allow the scorekeeper to set `deleted`.

**Reliability (issue #63):** every Firebase call the user waits on is wrapped in `withTimeout` (sign-in and `createMatch`, 15 s). A sign-in promise is only cached once it succeeds; `abandonFirebaseSignIn()` drops an unfinished one (Share modal Cancel, and resume after the tab was hidden ≥60 s, which also calls `reconnectFirebase()`). `generateOverlayMP4` has a stall watchdog (`ENCODER_STALL_MS`, paused while the page is hidden) covering backpressure and `flush()`, plus a cancel token.

**State updaters must be pure (2026-10-03 incident):** React may run a `setState(function(s) {…})` updater more than once, and replays it on later renders while an older non-urgent update is still queued. Take `Date.now()` and do Firebase writes **outside** updaters (use `stateRef.current` in async callbacks; `mirrorOnce` for non-idempotent pushes). A `setImmediate` shim before React loads keeps the scheduler off `MessageChannel`, which iOS Safari can lose while the tab is suspended, and a render watchdog (`RENDER_WATCHDOG_MS`) offers Reload if non-urgent renders still stall.

**Rejoin after Restore:** the autosave keeps `matchId`, but `role`/`isShared` are not persisted. `restoreAutosave` calls `rejoinShare`, which signs in, reads the match (`sync.rejoinMatch`), and, if `meta.scorekeeperUid` is still this device's anonymous uid, sets the role back to `scorekeeper` and pushes what the server missed (`sync.resyncMatch`, planned by the pure `planPointResync`: append the missing tail, or replace the whole log if they diverged). If the device isn't the owner any more, the stale `matchId` is cleared; a network failure keeps it and offers Retry.

**Warm-up set:** `state.warmupSet` (persisted in the autosave) marks set 1 as a warm-up. It can be toggled only while set 1 is being played (`canToggleWarmup`), so no recorded set score is ever rewritten. `scorePoint` and `replayPointLog` (used by undo) keep the warm-up result in `setHistory` with `warmup:true` but never add it to `setsA`/`setsB`. Labels use `effectiveSetOffset(state)` (−1 while the flag is on, otherwise the manual `setNumberOffset`); `buildMetaPatch` mirrors that effective value as `setNumberOffset`, so spectators need no new field and `firebase-rules.json` is unchanged. The CSV `Set` column holds the displayed set number (0 for the warm-up); `parseCSVToEntries` labels with `formatSetLabel`. At a set break the overlay and importer take the new set score from the next point's `setsA`/`setsB`, so a warm-up never shows as a won set.

**Spectator screen wake lock:** `SpectatorView` keeps a propped-up tablet from dimming or locking via `createWakeLock` (inside the tested sentinel region). It requests the native Screen Wake Lock and re-requests on `visibilitychange` (the browser drops it when the tab is hidden). If the native lock is missing or denied (iOS Low Power Mode, older iOS), it falls back to `createVideoKeepAwake`, a hidden silent looping 1.5 KB mp4 that iOS treats like video playback. The first tap on the page retries both (browsers may need a user gesture). The status line under the banner shows the result: green-grey "Screen stays on…" (with "(video mode)" for the fallback) or an amber warning with the rejection reason in brackets, e.g. `[NotAllowedError]`. Covered by `tests/wakelock.test.mjs`.

**Spectator tablet layout:** `.app` is a 480px phone column on every screen; on the spectator screen it gets `.is-spectator` (no max-width). From 600px wide the score scales with the viewport (`vw`/`vh`); in landscape at ≥900px the screen becomes two columns (`.spectator-main` scoreboard, `.spectator-side` previous sets, highlight form and list). Below 600px the phone layout is unchanged (the wrappers are `display: contents`, DOM order is restored with `order`). Scorekeeper screens are still phone-width.

**Spectator URL:** `https://<host>/scorelayer-volley/?m={matchId}`. Generated client-side by the Share modal; spectators see a QR that decodes to that URL.

**Parent highlights in exports:** YouTube chapters, CSV, Highlights SRT, **and** the in-video score overlay (`buildOverlayEntries`) all merge accepted (non-deleted) parent submissions in addition to the scorekeeper's `★` highlights. Parent timestamps come from the submitting client's `Date.now()` at button-press, so they align with the same `syncTimestamp` the scorekeeper used. For the overlay, each parent highlight whose offset falls inside an existing score entry flips that entry's `highlight=true` and appends `[tag · name · note]` to `highlightNote` (joined onto any existing scorekeeper note with ` + `).

**Beta-era share links:** `index-v3.html` exists at the repo root as a thin client-side redirect to `index.html` (preserving any `?m=` query string), so QR codes and links generated during the v3.0 beta keep working.
