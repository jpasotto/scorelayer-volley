// Warm-up set: set 1 can be flagged while it is being played. It is labelled
// "Warm-up" (set 0), later sets are renumbered, and its result never counts
// toward the match score. Run with: `node --test tests/`
import { test } from "node:test";
import assert from "node:assert/strict";
import { helpers } from "./harness.mjs";

const SYNC = 1_000_000;

// Build a point log the way scorePoint does, honouring the warm-up flag.
// `sets` is a list of [winner, loserPoints] per set, played straight (winner reaches target).
function playLog(sets, warmupSet) {
  const log = [];
  let setsA = 0, setsB = 0, currentSet = 1, t = SYNC;
  for (const [winner, loserPts] of sets) {
    const target = helpers.getTargetPoints(setsA, setsB);
    let a = 0, b = 0;
    // loser's points first, then the winner's
    const seq = [];
    for (let i = 0; i < loserPts; i++) seq.push(winner === "A" ? "B" : "A");
    for (let i = 0; i < target; i++) seq.push(winner);
    for (const team of seq) {
      if (team === "A") a++; else b++;
      t += 30_000;
      const setWon = helpers.isSetWon(a, b, target);
      log.push({ team, pointsA: a, pointsB: b, setsA, setsB, setNum: currentSet, timestamp: t, wallClock: t, correction: false, highlight: false, highlightNote: null, setWon });
      if (setWon) {
        const isWarmup = warmupSet && currentSet === 1;
        if (!isWarmup) { if (a > b) setsA++; else setsB++; }
        currentSet++;
        t += 120_000; // set break, long enough for the QR screen
        break;
      }
    }
  }
  return log;
}

test("effectiveSetOffset: warm-up forces -1, otherwise the manual offset", () => {
  assert.equal(helpers.effectiveSetOffset({ warmupSet: true, setNumberOffset: 1 }), -1);
  assert.equal(helpers.effectiveSetOffset({ warmupSet: false, setNumberOffset: 1 }), 1);
  assert.equal(helpers.effectiveSetOffset({}), 0);
  assert.equal(helpers.formatSetLabel(1, -1), "Warm-up");
  assert.equal(helpers.formatSetLabel(2, -1), "Set 1");
});

test("canToggleWarmup: only while set 1 is being played", () => {
  const base = { matchStarted: true, matchOver: false, extraSetMode: false, currentSet: 1, setHistory: [] };
  assert.equal(helpers.canToggleWarmup(base), true);
  assert.equal(helpers.canToggleWarmup({ ...base, currentSet: 2, setHistory: [{}] }), false);
  assert.equal(helpers.canToggleWarmup({ ...base, matchStarted: false }), false);
  assert.equal(helpers.canToggleWarmup({ ...base, matchOver: true }), false);
  assert.equal(helpers.canToggleWarmup({ ...base, extraSetMode: true }), false);
});

test("replayPointLog: warm-up result kept in history but not in the set score", () => {
  const log = playLog([["A", 20], ["B", 18]], true);
  const r = helpers.replayPointLog(log, true);
  assert.equal(r.setsA, 0);
  assert.equal(r.setsB, 1);
  assert.equal(r.currentSet, 3);
  assert.equal(r.setHistory.length, 2);
  assert.equal(r.setHistory[0].warmup, true);
  assert.equal(r.setHistory[1].warmup, undefined);
});

test("replayPointLog without the flag counts set 1 as usual", () => {
  const log = playLog([["A", 20], ["B", 18]], false);
  const r = helpers.replayPointLog(log, false);
  assert.equal(r.setsA, 1);
  assert.equal(r.setsB, 1);
});

test("warm-up + 3 sets won: match needs 3 counted sets, tie-break target uses the corrected score", () => {
  // Warm-up, then A-B-A-B: 2:2 → the 5th counted set (6th played) is the tie-break.
  const log = playLog([["A", 10], ["A", 10], ["B", 10], ["A", 10], ["B", 10]], true);
  const r = helpers.replayPointLog(log, true);
  assert.equal(r.setsA, 2);
  assert.equal(r.setsB, 2);
  assert.equal(helpers.getTargetPoints(r.setsA, r.setsB), 15);
});

test("exports label the warm-up and renumber later sets", () => {
  const log = playLog([["A", 20], ["B", 18]], true);
  const srt = helpers.generateSRT(log, SYNC, "Home", "Away", -1);
  assert.match(srt, /Warm-up \| Home 0 - 1 Away/);
  assert.match(srt, /Set 1 \| Home 1 - 0 Away/);
  assert.doesNotMatch(srt, /Set 2/);
  const chapters = helpers.buildYouTubeChapterList(log, SYNC, "Home", "Away", -1, []).map((c) => c.text);
  assert.ok(chapters.includes("Warm-up Start"));
  assert.ok(chapters.includes("Set 1 Start"));
});

test("overlay: the QR/reset screen after the warm-up shows Sets 0:0", () => {
  const log = playLog([["A", 20], ["B", 18]], true);
  const entries = helpers.buildOverlayEntries(log, SYNC, "Home", "Away", "", -1, []);
  const qr = entries.find((e) => e.type === "qr");
  const reset = entries.find((e) => e.type === "reset");
  assert.equal(qr.sets_score, "Sets 0:0");
  assert.equal(qr.set_info, "Warm-up");
  assert.equal(reset.set_info, "Set 1");
  assert.ok(!entries.some((e) => e.sets_score === "Sets 1:0"), "warm-up never shows as a won set");
});

test("overlay without warm-up still counts the set at the break", () => {
  const log = playLog([["A", 20], ["B", 18]], false);
  const entries = helpers.buildOverlayEntries(log, SYNC, "Home", "Away", "", 0, []);
  assert.equal(entries.find((e) => e.type === "qr").sets_score, "Sets 1:0");
});

test("CSV round trip keeps the Warm-up label and the corrected set score", () => {
  const log = playLog([["A", 20], ["B", 18]], true);
  const csv = helpers.generateCSV(log, SYNC, "Home", "Away", "", [], -1);
  const firstRow = csv.split("\n")[1].split(",");
  assert.equal(firstRow[3], "0", "warm-up exported as set 0");
  const r = helpers.parseCSVToEntries(csv, "");
  assert.ok(!r.error, r.error);
  const scoreEntries = r.entries.filter((e) => e.type === "score" && !e.blank);
  assert.equal(scoreEntries[0].set_info, "Warm-up");
  assert.ok(scoreEntries.some((e) => e.set_info === "Set 1"));
  assert.ok(!scoreEntries.some((e) => e.set_info === "Set 2"));
  assert.equal(r.entries.find((e) => e.type === "qr").sets_score, "Sets 0:0");
  const sets = JSON.parse(JSON.stringify(r.entries.map((e) => e.sets_score)));
  assert.ok(!sets.includes("Sets 1:0"));
});

test("CSV without offset is unchanged (Set column = raw set number)", () => {
  const log = playLog([["A", 20]], false);
  const csv = helpers.generateCSV(log, SYNC, "Home", "Away", "", []);
  assert.equal(csv.split("\n")[1].split(",")[3], "1");
});
