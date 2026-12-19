// Autosave during the warm-up: a match that was started and synced but has no
// points yet must be saved and offered for restore after a tab discard.
// Run with: `node --test tests/`
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { helpers } from "./harness.mjs";

const realStorage = helpers.localStorage;
let store;

beforeEach(() => {
  store = {};
  helpers.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
});
afterEach(() => { helpers.localStorage = realStorage; });

function warmupState(overrides) {
  return {
    ...helpers.createInitialState(),
    teamA: "Home Team", teamB: "Away Team",
    matchStarted: true,
    syncTimestamp: 1700000000000,
    matchId: "abc123",
    ...overrides,
  };
}

test("shouldAutosave: true once the match has started, even with no points", () => {
  assert.equal(helpers.shouldAutosave(warmupState()), true);
  assert.equal(helpers.shouldAutosave(warmupState({ pointLog: [] })), true);
});

test("shouldAutosave: false on the setup screen (match not started)", () => {
  assert.equal(helpers.shouldAutosave(warmupState({ matchStarted: false })), false);
  assert.equal(helpers.shouldAutosave(null), false);
});

test("a synced match with no points survives a reload", () => {
  const s = warmupState();
  assert.equal(s.pointLog.length, 0);
  helpers.autosaveState(s);
  const saved = helpers.loadAutosave();
  assert.ok(saved, "restore must be offered");
  assert.equal(saved.syncTimestamp, 1700000000000);
  assert.equal(saved.teamA, "Home Team");
  assert.equal(saved.teamB, "Away Team");
  assert.equal(saved.matchId, "abc123");
  assert.equal(saved.pointLog.length, 0);
});

test("a setup-screen autosave is still not offered for restore", () => {
  helpers.autosaveState(warmupState({ matchStarted: false }));
  assert.equal(helpers.loadAutosave(), null);
});
