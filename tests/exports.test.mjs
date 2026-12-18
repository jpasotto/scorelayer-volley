// Tier-1 unit tests for the export pipeline. Run with: `node --test tests/`
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { helpers } from "./harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(here, "fixtures", "sample-match.json"), "utf8")
);
const { syncTimestamp, teamA, teamB, matchTitle, setNumberOffset, pointLog, parentHighlights } = fixture;

const STAR = "★"; // scorekeeper highlight prefix
const SPARKLE = "⭐"; // parent highlight prefix

// ---------- buildYouTubeChapterList ----------

test("buildYouTubeChapterList: empty pointLog + empty parentHighlights → only Match Start", () => {
  const out = helpers.buildYouTubeChapterList([], syncTimestamp, teamA, teamB, 0, []);
  assert.equal(out.length, 1);
  assert.equal(out[0].timeMs, 0);
  assert.equal(out[0].text, "Match Start");
});

test("buildYouTubeChapterList: scorekeeper highlight points to the rally start (previous point), not the score", () => {
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, []);
  const greatSpike = out.find((c) => c.text.includes("Great spike"));
  assert.ok(greatSpike, "expected a chapter for the Great spike highlight");
  // The scoring point is at 90000ms (1:30); its rally started at the previous
  // point, 60000ms (1:00) — that's where the chapter must land (issue #58).
  assert.equal(greatSpike.timeMs, 60000);
  assert.equal(helpers.msToChapterTime(greatSpike.timeMs), "1:00");
  assert.ok(greatSpike.text.startsWith(STAR));
});

test("buildYouTubeChapterList: deleted parent highlight is excluded", () => {
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, parentHighlights);
  assert.ok(!out.some((c) => c.text.includes("Should be hidden")));
  assert.ok(!out.some((c) => c.text.includes("Mallory")));
});

test("buildYouTubeChapterList: parent highlight colliding with existing chapter is bumped by +1000ms", () => {
  // Set 1 starts at 30s; place a parent highlight at the exact same offset.
  const colliding = [{ clientTimestamp: syncTimestamp + 30000, name: "Pat", note: "same time", deleted: false }];
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, colliding);
  const pat = out.find((c) => c.text.includes("Pat"));
  assert.ok(pat, "expected Pat's chapter to appear");
  assert.equal(pat.timeMs, 31000, "collision should bump by +1000ms (1s)");
});

test("buildYouTubeChapterList: parent highlights with negative offsets are dropped", () => {
  const negative = [
    { clientTimestamp: syncTimestamp - 5000, name: "Early", note: "before sync", deleted: false },
    { clientTimestamp: syncTimestamp + 100000, name: "Alice", note: "Big rally", deleted: false },
  ];
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, negative);
  assert.ok(!out.some((c) => c.text.includes("Early")));
  assert.ok(out.some((c) => c.text.includes("Alice")));
});

test("buildYouTubeChapterList: output is strictly ascending by timeMs", () => {
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, parentHighlights);
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].timeMs > out[i - 1].timeMs, `chapter ${i} not strictly after chapter ${i - 1}`);
  }
});

test("buildYouTubeChapterList: realistic match passes validateYouTubeChapters", () => {
  const out = helpers.buildYouTubeChapterList(pointLog, syncTimestamp, teamA, teamB, 0, parentHighlights);
  const result = helpers.validateYouTubeChapters(out);
  assert.equal(result.valid, true, `expected valid; got errors: ${result.errors.join(" | ")}`);
  assert.equal(result.errors.length, 0);
});

test("buildYouTubeChapterList: #58 — highlight points to the previous point's time (rally start), not the score", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 5000,  setNum: 1, pointsA: 1, pointsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 20000, setNum: 1, pointsA: 2, pointsB: 0, highlight: false, highlightNote: null },
    // Highlight at +40s; its rally started at the previous point (+20s).
    { timestamp: sync + 40000, setNum: 1, pointsA: 3, pointsB: 0, highlight: true,  highlightNote: "Great spike" },
    { timestamp: sync + 55000, setNum: 1, pointsA: 4, pointsB: 0, highlight: false, highlightNote: null },
  ];
  const out = helpers.buildYouTubeChapterList(log, sync, "Home", "Away", 0, []);
  const hl = out.find((c) => c.text.includes("Great spike"));
  assert.ok(hl, "expected the highlight chapter");
  assert.equal(hl.timeMs, 20000, "chapter must point to the previous point (rally start), not the score at 40000");
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].timeMs > out[i - 1].timeMs, "chapters strictly ascending");
  }
});

test("buildYouTubeChapterList: #58 — back-shift is capped at 60s for long dead-time gaps", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 5000,   setNum: 1, pointsA: 1, pointsB: 0, highlight: false, highlightNote: null },
    // 195s gap before the highlight (e.g. a timeout): must cap at score - 60s.
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, highlight: true,  highlightNote: "Setter" },
  ];
  const out = helpers.buildYouTubeChapterList(log, sync, "Home", "Away", 0, []);
  const hl = out.find((c) => c.text.includes("Setter"));
  assert.equal(hl.timeMs, 200000 - 60000, "back-shift capped to score - 60s, not the 195s-earlier point");
});

test("buildYouTubeChapterList: #58 — highlight on a set's first point is not shifted into the previous set", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 5000,   setNum: 1, pointsA: 1,  pointsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 25000,  setNum: 1, pointsA: 25, pointsB: 0, highlight: false, highlightNote: null },
    // First point of set 2, highlighted, 90s after the set-1 end → no in-set
    // predecessor, so it must keep its own time (set start), not jump into the break.
    { timestamp: sync + 115000, setNum: 2, pointsA: 1,  pointsB: 0, highlight: true,  highlightNote: "Opening" },
    { timestamp: sync + 130000, setNum: 2, pointsA: 2,  pointsB: 0, highlight: false, highlightNote: null },
  ];
  const out = helpers.buildYouTubeChapterList(log, sync, "Home", "Away", 0, []);
  const hl = out.find((c) => c.text.includes("Opening"));
  const set2 = out.find((c) => c.text === "Set 2 Start");
  assert.equal(set2.timeMs, 115000, "Set 2 Start sits at the set's first point");
  // The highlight's own time == Set 2 Start, so it bumps +1s off that chapter
  // rather than jumping back ~90s into the inter-set break.
  assert.equal(hl.timeMs, 116000, "first-point-of-set highlight stays at set start (+1s bump), not shifted into the break");
});

test("buildYouTubeChapterList: #51 — set-1 highlight near 0:00 does not duplicate the 0:00 chapter", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 500,   setNum: 1, pointsA: 1, pointsB: 0, highlight: true,  highlightNote: "Opening ace" },
    { timestamp: sync + 30000, setNum: 1, pointsA: 2, pointsB: 0, highlight: false, highlightNote: null },
  ];
  const out = helpers.buildYouTubeChapterList(log, sync, "Home", "Away", 0, []);
  const atZero = out.filter((c) => c.timeMs === 0);
  assert.equal(atZero.length, 1, "only the Set 1 Start chapter should sit at 0:00");
  assert.equal(atZero[0].text, "Set 1 Start", "the single 0:00 chapter is the set start, not the highlight");
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].timeMs > out[i - 1].timeMs, "chapters strictly ascending");
  }
});

// ---------- generateCSV ----------

test("generateCSV: each point produces one row with the documented columns", () => {
  const csv = helpers.generateCSV(pointLog, syncTimestamp, teamA, teamB, "title", []);
  const lines = csv.split("\n");
  assert.equal(lines[0], "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay");
  assert.equal(lines.length, 1 + pointLog.length, "header + one row per point");
  // First point row: Index=1, scoring team is teamA, no highlight, no correction.
  assert.ok(lines[1].startsWith("1,"));
  assert.ok(lines[1].includes("," + teamA + ","));
});

test("generateCSV: parent highlights emit additional rows with ScoringTeam=PARENT", () => {
  const csv = helpers.generateCSV(pointLog, syncTimestamp, teamA, teamB, "title", parentHighlights);
  const lines = csv.split("\n");
  const parentRows = lines.filter((l) => l.includes(",PARENT,"));
  assert.equal(parentRows.length, 2, "two visible parent highlights expected (Alice, Bob; Mallory deleted)");
  assert.ok(parentRows.some((r) => r.includes("Alice: Big rally")));
  assert.ok(parentRows.some((r) => r.includes("Bob: Net violation?")));
  assert.ok(!lines.some((l) => l.includes("Should be hidden")));
});

test("generateCSV: matchTitle is CSV-escaped (quotes doubled, commas wrapped)", () => {
  const tricky = 'He said "go", I went';
  const csv = helpers.generateCSV(pointLog, syncTimestamp, teamA, teamB, tricky, []);
  // Each row's MatchTitle column is wrapped in quotes; embedded quotes are doubled per RFC 4180.
  assert.ok(csv.includes('"He said ""go"", I went"'));
});

// ---------- parseCSVToEntries (import / recovery) ----------

const NO_OFFSET_CSV = [
  "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
  '1,09:32:39,,1,1,0,0,0,Slf,N,N,"","","Slf 1-0 Recuerdo"',
  '2,09:32:40,,1,1,1,0,0,Recuerdo,N,N,"","","Slf 1-1 Recuerdo"',
  '3,09:32:44,,1,1,0,0,0,Recuerdo,Y,N,"","","Slf 1-0 Recuerdo"', // correction row → skipped
  '4,09:33:09,,1,2,0,0,0,Slf,N,N,"","","Slf 2-0 Recuerdo"',
].join("\n");

test("parseCSVToEntries: empty VideoOffset_ms falls back to a WallClock-derived timeline (match scored without Sync)", () => {
  const res = helpers.parseCSVToEntries(NO_OFFSET_CSV);
  assert.ok(!res.error, `expected a successful parse, got error: ${res.error}`);
  assert.equal(res.teamA, "Slf");
  assert.equal(res.teamB, "Recuerdo");
  // 3 scoring rows (the Correction=Y row is dropped).
  assert.equal(res.pointLog.length, 3, "correction row must be excluded");
  // First data row anchors the timeline at 0; others are relative to it.
  assert.equal(res.pointLog[0].timestamp, 0, "first point anchored at offset 0");
  assert.equal(res.pointLog[1].timestamp, 1000, "09:32:40 is 1s after the anchor");
  assert.equal(res.pointLog[2].timestamp, 30000, "09:33:09 is 30s after the anchor");
  assert.ok(res.entries.length > 0, "overlay entries must be produced");
});

test("parseCSVToEntries: numeric VideoOffset_ms still takes precedence over WallClock", () => {
  const csv = [
    "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
    '1,09:32:39,5000,1,1,0,0,0,Slf,N,N,"","","Slf 1-0 Recuerdo"',
    '2,09:32:40,8000,1,1,1,0,0,Recuerdo,N,N,"","","Slf 1-1 Recuerdo"',
  ].join("\n");
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(!res.error, `expected success, got: ${res.error}`);
  assert.equal(res.pointLog[0].timestamp, 5000, "uses the explicit offset, not the wall clock");
  assert.equal(res.pointLog[1].timestamp, 8000);
});

test("parseCSVToEntries: rows with neither offset nor parseable WallClock are rejected", () => {
  const csv = [
    "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
    '1,,,1,1,0,0,0,Slf,N,N,"","","Slf 1-0 Recuerdo"',
  ].join("\n");
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(res.error, "expected an error when no timing source is available");
});

test("parseCSVToEntries: the point immediately before a highlight is kept in pointLog (not dropped)", () => {
  // Regression guard: every imported point must land in pointLog, or imported
  // YouTube chapters / Highlights SRT lose it and mis-place the highlight
  // (the bug: import dropped the point before each ★).
  const csv = [
    "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
    '1,00:00:05,5000,1,1,0,0,0,A,N,N,"","T","A 1-0 B"',
    '2,00:00:50,50000,1,2,0,0,0,A,N,N,"","T","A 2-0 B"',   // immediately before the highlight
    '3,00:01:00,60000,1,3,0,0,0,A,N,Y,"Spike","T","A 3-0 B"',
  ].join("\n");
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(!res.error, res.error);
  assert.equal(res.pointLog.length, 3, "all 3 points kept — the 2-0 point before the ★ must not be dropped");
  assert.equal(res.pointLog.map((p) => p.timestamp).join(","), "5000,50000,60000");
  // With the in-between point present, the highlight chapter points to it (50s),
  // not back to the first point / a capped offset.
  const out = helpers.buildYouTubeChapterList(res.pointLog, 0, "A", "B", 0, []);
  const hl = out.find((c) => c.text.includes("Spike"));
  assert.equal(hl.timeMs, 50000, "highlight chapter points to the 2-0 point (its true rally start)");
});

// ---------- generateSRT / generateHighlightsSRT ----------

test("generateSRT: cue indices are 1-based and contiguous", () => {
  const srt = helpers.generateSRT(pointLog, syncTimestamp, teamA, teamB, 0);
  // SRT cues are blank-line separated; first line of each cue is the index.
  const cues = srt.split("\n\n").filter((b) => b.trim().length > 0);
  cues.forEach((cue, i) => {
    const firstLine = cue.split("\n")[0];
    assert.equal(firstLine, String(i + 1), `cue ${i} should have index ${i + 1}, got "${firstLine}"`);
  });
});

test("generateSRT: timecode format is HH:MM:SS,mmm (comma, not period)", () => {
  const srt = helpers.generateSRT(pointLog, syncTimestamp, teamA, teamB, 0);
  const timeLines = srt.split("\n").filter((l) => l.includes("-->"));
  assert.ok(timeLines.length > 0);
  const re = /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}$/;
  timeLines.forEach((l) => assert.match(l, re));
});

test("generateHighlightsSRT: merges parent highlights and sorts by startMs", () => {
  const srt = helpers.generateHighlightsSRT(pointLog, syncTimestamp, teamA, teamB, 0, parentHighlights);
  assert.ok(srt.includes("Alice: Big rally"));
  assert.ok(srt.includes("Bob: Net violation?"));
  assert.ok(!srt.includes("Should be hidden"));
  // Verify ordering: parse the start times and confirm ascending.
  const starts = srt
    .split("\n")
    .filter((l) => l.includes("-->"))
    .map((l) => l.split(" --> ")[0]);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] >= starts[i - 1], `entry ${i} starts before ${i - 1}`);
  }
});

test("generateHighlightsSRT: parent highlights get an 8-second window", () => {
  const srt = helpers.generateHighlightsSRT(pointLog, syncTimestamp, teamA, teamB, 0, parentHighlights);
  // Find Alice's cue and parse its time line. Alice = ⭐ prefix.
  const cues = srt.split("\n\n").filter((b) => b.includes("Alice"));
  assert.equal(cues.length, 1);
  const timeLine = cues[0].split("\n").find((l) => l.includes("-->"));
  const [start, end] = timeLine.split(" --> ").map(parseSrtTime);
  assert.equal(end - start, 8000, "parent-highlight window should be exactly 8s");
});

// ---------- msToChapterTime ----------

test("msToChapterTime: returns MM:SS below 1h, H:MM:SS at/above 1h, with the boundary at 60min", () => {
  assert.equal(helpers.msToChapterTime(0), "0:00");
  assert.equal(helpers.msToChapterTime(59_000), "0:59");
  assert.equal(helpers.msToChapterTime(60_000), "1:00");
  assert.equal(helpers.msToChapterTime(3_599_000), "59:59");
  assert.equal(helpers.msToChapterTime(3_600_000), "1:00:00");
  assert.equal(helpers.msToChapterTime(3_661_000), "1:01:01");
});

// ---------- buildOverlayEntries ----------

test("buildOverlayEntries: regression #35 — rally-before-highlight not dropped; ★ propagated back", () => {
  // 5-point pointLog, set 1, synced at a real epoch timestamp
  const sync = 1700000000000; // non-zero so the falsy guard passes
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 300000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: true,  highlightNote: "Great play" },
    { timestamp: sync + 400000, setNum: 1, pointsA: 4, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 500000, setNum: 1, pointsA: 5, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];

  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);

  // All entries must pass end > start (none collapsed/dropped)
  entries.forEach((e, i) => {
    assert.ok(e.end > e.start, `entry ${i} has end <= start (collapsed): start=${e.start} end=${e.end}`);
  });

  // The entry showing "2 : 0" (pre-rally score) should have highlight: true
  const score2 = entries.find(e => e.score && e.score.includes("2 : 0"));
  assert.ok(score2, "expected an entry with score 2 : 0");
  assert.equal(score2.highlight, true, "entry with 2 : 0 should have highlight: true (★ propagated back)");

  // The entry showing "3 : 0" (scoring point) should also have highlight: true
  const score3 = entries.find(e => e.score && e.score.includes("3 : 0"));
  assert.ok(score3, "expected an entry with score 3 : 0");
  assert.equal(score3.highlight, true, "entry with 3 : 0 should have highlight: true");

  // No gap: score2's end should equal score3's start
  assert.equal(score2.end, score3.start, "no gap: 2:0 entry end must equal 3:0 entry start");
});

test("buildOverlayEntries: non-highlight pointLog → all score entries have highlight: false", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 300000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];

  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);
  const scoreEntries = entries.filter(e => e.type === 'score');
  assert.equal(scoreEntries.length, 3, "expected 3 score entries");
  scoreEntries.forEach((e, i) => {
    assert.equal(e.highlight, false, `entry ${i} should have highlight: false`);
  });
});

test("buildOverlayEntries: parent highlight marks the score entry whose window contains its timestamp", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 300000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  // Parent submits at sync + 250s — falls inside the second score entry's window.
  const ph = [
    { clientTimestamp: sync + 250000, name: "Alice", note: "Big rally", tag: "ace", deleted: false },
  ];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  const target = entries.find(e => e.type === "score" && e.score && e.score.includes("2 : 0"));
  assert.ok(target, "expected entry for score 2 : 0");
  assert.equal(target.highlight, true, "parent highlight should flip the matching entry to highlight=true");
  assert.ok(target.highlightNote && target.highlightNote.includes("Alice"), "highlightNote should include the parent name");
  assert.ok(target.highlightNote.includes("Ace"), "highlightNote should include the tag label");
  assert.ok(target.highlightNote.includes("Big rally"), "highlightNote should include the parent note");
});

test("buildOverlayEntries: deleted parent highlights are ignored", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const ph = [
    { clientTimestamp: sync + 150000, name: "Mallory", note: "noise", deleted: true },
  ];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  entries.filter(e => e.type === "score").forEach(e => {
    assert.equal(e.highlight, false, "no entry should be flagged when the only parent highlight is deleted");
  });
});

test("buildOverlayEntries: parent highlight with negative offset is ignored", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const ph = [{ clientTimestamp: sync - 5000, name: "Early", note: "pre-sync", deleted: false }];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  entries.filter(e => e.type === "score").forEach(e => {
    assert.equal(e.highlight, false, "negative-offset parent highlight must not mark any entry");
  });
});

test("buildOverlayEntries: parent highlight on a scorekeeper-starred entry appends with ' + ' rather than overwriting", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: true,  highlightNote: "Great spike" },
    { timestamp: sync + 300000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  // Parent presses within the scorekeeper star window (issue #51 caps the ★ to
  // OVERLAY_STAR_SEC after the score appears at +200s), so this is genuine
  // agreement on the same moment and must append rather than overwrite.
  const ph = [{ clientTimestamp: sync + 202000, name: "Alice", note: "agreed", deleted: false }];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  const target = entries.find(e => e.type === "score" && e.score && e.score.includes("2 : 0") && e.highlight);
  assert.ok(target, "expected highlighted score 2 : 0 entry");
  assert.ok(target.highlightNote.includes("Great spike"), "original scorekeeper note must be preserved");
  assert.ok(target.highlightNote.includes("Alice"), "parent name must be appended");
  assert.ok(target.highlightNote.includes(" + "), "join must use ' + ' delimiter");
});

test("buildOverlayEntries: omitting parentHighlights arg leaves output unchanged (back-compat)", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const without = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);
  const withEmpty = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, []);
  assert.deepEqual(without, withEmpty, "no-arg and empty-array forms must produce identical output");
});

test("buildOverlayEntries: set-boundary guard — highlight on first point of set 2 does not propagate to last entry of set 1", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 100000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 200000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    // First point of set 2 with highlight — must NOT back-propagate to set 1
    { timestamp: sync + 300000, setNum: 2, pointsA: 1, pointsB: 0, setsA: 1, setsB: 0, highlight: true,  highlightNote: "Ace" },
    { timestamp: sync + 400000, setNum: 2, pointsA: 2, pointsB: 0, setsA: 1, setsB: 0, highlight: false, highlightNote: null },
  ];

  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);

  // Find the last set-1 score entry
  const set1Entries = entries.filter(e => e.type === 'score' && e.set_info && e.set_info.includes("1"));
  assert.ok(set1Entries.length > 0, "expected at least one set-1 score entry");
  const lastSet1 = set1Entries[set1Entries.length - 1];
  assert.equal(lastSet1.highlight, false, "last set-1 entry must keep highlight: false (cross-set propagation blocked)");
});

test("buildOverlayEntries: #51 — highlighted score entry splits into lit head (~5s) + unlit tail", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 4000,  setNum: 1, pointsA: 9,  pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 16000, setNum: 1, pointsA: 10, pointsB: 0, setsA: 0, setsB: 0, highlight: true,  highlightNote: "Great spike" },
    { timestamp: sync + 28000, setNum: 1, pointsA: 11, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);
  entries.forEach((e, i) => assert.ok(e.end > e.start, `entry ${i} collapsed`));

  const tenZero = entries.filter((e) => e.type === "score" && e.score && e.score.includes("10 : 0"));
  assert.equal(tenZero.length, 2, "highlighted 10:0 score should split into lit head + unlit tail");
  const head = tenZero[0], tail = tenZero[1];
  assert.equal(head.highlight, true, "head is lit");
  assert.equal(tail.highlight, false, "tail is unlit");
  assert.equal(head.highlightNote, "Great spike");
  assert.equal(tail.highlightNote, null);
  assert.ok(Math.abs((head.end - head.start) - helpers.OVERLAY_STAR_SEC) < 0.001, "head ≈ OVERLAY_STAR_SEC long");
  assert.equal(head.end, tail.start, "head and tail must be contiguous");
  // The rally (9:0) entry stays fully lit via #35 back-propagation
  const nineZero = entries.find((e) => e.type === "score" && e.score && e.score.includes("9 : 0"));
  assert.equal(nineZero.highlight, true, "rally entry stays lit");
});

test("buildOverlayEntries: #51 — short highlighted entry (<= star window) stays a single lit entry", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 4000, setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 8000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: true,  highlightNote: "Quick" },
    { timestamp: sync + 11000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0);
  const twoZero = entries.filter((e) => e.type === "score" && e.score && e.score.includes("2 : 0"));
  assert.equal(twoZero.length, 1, "short highlighted entry must not split");
  assert.equal(twoZero[0].highlight, true);
});

test("buildOverlayEntries: #51 — parent highlight on a long entry produces lit head + unlit tail", () => {
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 4000,  setNum: 1, pointsA: 1, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 16000, setNum: 1, pointsA: 2, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 40000, setNum: 1, pointsA: 3, pointsB: 0, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  const ph = [{ clientTimestamp: sync + 18000, name: "Alice", note: "Big rally", deleted: false }];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  entries.forEach((e, i) => assert.ok(e.end > e.start, `entry ${i} collapsed`));
  const twoZero = entries.filter((e) => e.type === "score" && e.score && e.score.includes("2 : 0"));
  assert.equal(twoZero.length, 2, "parent-marked long entry should split into head + tail");
  assert.equal(twoZero[0].highlight, true, "head is lit");
  assert.ok(twoZero[0].highlightNote.includes("Alice"), "head note includes parent name");
  assert.ok(Math.abs((twoZero[0].end - twoZero[0].start) - helpers.OVERLAY_STAR_SEC) < 0.001, "head ≈ OVERLAY_STAR_SEC long");
  assert.equal(twoZero[1].highlight, false, "tail is unlit");
  assert.equal(twoZero[0].end, twoZero[1].start, "head and tail must be contiguous");
});

test("buildOverlayEntries: spectator highlight back-propagates the ★ to the rally (previous) entry", () => {
  // Mirrors the scorekeeper behavior: a parent who taps just after the score
  // appears should also light the play that produced it (the previous point's
  // entry), not only the 5s tail on the new score.
  const sync = 1700000000000;
  const log = [
    { timestamp: sync + 4000,  setNum: 1, pointsA: 0, pointsB: 18, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 16000, setNum: 1, pointsA: 0, pointsB: 19, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 40000, setNum: 1, pointsA: 0, pointsB: 20, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
    { timestamp: sync + 52000, setNum: 1, pointsA: 0, pointsB: 21, setsA: 0, setsB: 0, highlight: false, highlightNote: null },
  ];
  // Parent taps just after 0-20 appears (entry window [40s, 52s]).
  const ph = [{ clientTimestamp: sync + 42000, name: "Dad", note: "Nice dig", deleted: false }];
  const entries = helpers.buildOverlayEntries(log, sync, "Home", "Away", "Test", 0, ph);
  entries.forEach((e, i) => assert.ok(e.end > e.start, `entry ${i} collapsed`));

  // Rally entry (0-19) — the play that produced 0-20 — must be lit for its full duration.
  const rally = entries.filter((e) => e.type === "score" && e.score && e.score.includes("0 : 19"));
  assert.equal(rally.length, 1, "rally entry must not be split");
  assert.equal(rally[0].highlight, true, "rally (0-19) entry must be lit via back-propagation");
  assert.ok(rally[0].highlightNote && rally[0].highlightNote.includes("Dad"), "rally note carries the parent blurb");

  // Matched entry (0-20) gets the capped 5s lit head.
  const twentyHead = entries.find((e) => e.type === "score" && e.score && e.score.includes("0 : 20") && e.highlight);
  assert.ok(twentyHead, "0-20 entry should have a lit head");
  assert.ok(Math.abs((twentyHead.end - twentyHead.start) - helpers.OVERLAY_STAR_SEC) < 0.001, "head ≈ OVERLAY_STAR_SEC long");

  // The earlier point (0-18) must stay unlit.
  const eighteen = entries.find((e) => e.type === "score" && e.score && e.score.includes("0 : 18"));
  assert.equal(eighteen.highlight, false, "points before the rally stay unlit");
});

// ---------- helpers ----------

function parseSrtTime(s) {
  // "HH:MM:SS,mmm" → ms
  const [hms, mmm] = s.split(",");
  const [h, m, sec] = hms.split(":").map(Number);
  return h * 3_600_000 + m * 60_000 + sec * 1000 + Number(mmm);
}

// ---------- parseCSVToEntries: unusable timing (2026-10-03 incident) ----------

const CSV_HEADER = "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay";
const csvRow = (i, offset, a, b) =>
  `${i},13:55:34,${offset},1,${a},${b},0,0,A,N,N,"","T","A ${a}-${b} B"`;

test("parseCSVToEntries: all points at the same time → clear error, no entries", () => {
  const rows = [CSV_HEADER];
  for (let i = 1; i <= 10; i++) rows.push(csvRow(i, 3655267 + (i > 5 ? 1 : 0), i, 0));
  const out = helpers.parseCSVToEntries(rows.join("\n"));
  assert.ok(out.error, "expected an error");
  assert.match(out.error, /no usable timing/);
  assert.equal(out.entries, undefined);
});

test("parseCSVToEntries: a run of same-time points → warning naming the rows, other points still exported", () => {
  const rows = [CSV_HEADER];
  rows.push(csvRow(1, 10000, 1, 0), csvRow(2, 40000, 2, 0), csvRow(3, 70000, 3, 0));
  for (let i = 4; i <= 7; i++) rows.push(csvRow(i, 95000, i, 0));
  const out = helpers.parseCSVToEntries(rows.join("\n"));
  assert.equal(out.error, undefined);
  assert.match(out.timingWarning, /rows 4–7/);
  assert.ok(out.entries.length > 0);
});

test("parseCSVToEntries: normally spaced points → no warning", () => {
  const rows = [CSV_HEADER];
  for (let i = 1; i <= 6; i++) rows.push(csvRow(i, i * 25000, i, 0));
  const out = helpers.parseCSVToEntries(rows.join("\n"));
  assert.equal(out.error, undefined);
  assert.equal(out.timingWarning, undefined);
});

// ---------- parseCSVToEntries: ★ never shifts the score (parity with buildOverlayEntries) ----------

test("parseCSVToEntries: a ★ point keeps its own start; the previous score is not swallowed, only lit", () => {
  const csv = [
    "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
    '1,00:00:10,10000,1,1,0,0,0,A,N,N,"","","A 1-0 B"',
    '2,00:00:50,50000,1,2,0,0,0,A,N,N,"","","A 2-0 B"',
    '3,00:01:30,90000,1,3,0,0,0,A,N,Y,"Spike","","A 3-0 B"',
    '4,00:02:00,120000,1,3,1,0,0,B,N,N,"","","A 3-1 B"',
  ].join("\n");
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(!res.error, res.error);
  const sc = res.entries.filter((e) => e.type === "score");
  const e20 = sc.find((e) => e.score.includes("2 : 0"));
  const e30 = sc.find((e) => e.score.includes("3 : 0") && e.highlight);
  assert.equal(e20.start, 50, "2-0 keeps its own start");
  assert.equal(e20.end, 90, "2-0 is not truncated: it shows until the 3-0 point is scored");
  assert.equal(e20.highlight, true, "the rally entry carries the ★");
  assert.equal(e20.highlightNote, "Spike");
  assert.equal(e30.start, 90, "3-0 appears when the point is scored, not at rally start");
});

test("parseCSVToEntries: a ★ on the set-ending point shows the pre-set-point score until the point is scored", () => {
  // Real case: 24-21 then ★ 25-21 ~39 s later. 25-21 must not appear at 24-21's time.
  const csv = [
    "Index,WallClock,VideoOffset_ms,Set,PointsA,PointsB,SetsA,SetsB,ScoringTeam,Correction,Highlight,HighlightNote,MatchTitle,ScoreDisplay",
    '1,00:00:00,0,2,23,21,1,0,B,N,N,"","","A 23-21 B"',
    '2,00:06:18,378000,2,24,21,1,0,A,N,N,"","","A 24-21 B"',
    '3,00:06:57,417000,2,25,21,1,0,A,N,Y,"","","A 25-21 B"',
    '4,00:10:52,652000,3,0,1,2,0,B,N,N,"","","A 0-1 B"',
  ].join("\n");
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(!res.error, res.error);
  const e2421 = res.entries.find((e) => e.type === "score" && e.score.includes("24 : 21"));
  assert.ok(e2421, "24-21 must be displayed (it was swallowed before)");
  assert.equal(e2421.start, 378);
  assert.equal(e2421.end, 417);
  const first2521 = res.entries.find((e) => e.type === "score" && e.score.includes("25 : 21"));
  assert.equal(first2521.start, 417, "25-21 starts at the point's own offset");
});

test("parseCSVToEntries: overlay entries match buildOverlayEntries for the same match (★ timing, star cap, set break)", () => {
  const E = 1700000000000;
  const mk = (off, setNum, a, b, setsA, setsB, team, hl, note) => ({
    timestamp: E + off, wallClock: E + off, setNum, pointsA: a, pointsB: b, setsA, setsB,
    team, correction: false, highlight: hl, highlightNote: note || "",
    setWon: Math.max(a, b) >= 25 && Math.abs(a - b) >= 2,
  });
  const log = [
    mk(10000, 1, 1, 0, 0, 0, "A", false),
    mk(50000, 1, 2, 0, 0, 0, "A", false),
    mk(90000, 1, 3, 0, 0, 0, "A", true, "Spike"),
    mk(120000, 1, 3, 1, 0, 0, "B", false),
    mk(130000, 1, 25, 1, 0, 0, "A", true),
    mk(500000, 2, 0, 1, 1, 0, "B", false),
    mk(540000, 2, 1, 1, 1, 0, "A", false),
  ];
  const csv = helpers.generateCSV(log, E, "A", "B", "", []);
  const imported = helpers.parseCSVToEntries(csv).entries;
  const live = helpers.buildOverlayEntries(log, E, "A", "B", "", 0, []);
  const pick = (e) => ({ type: e.type || "blank", start: e.start, end: e.end, score: e.score, hl: !!e.highlight, note: e.highlightNote || null });
  assert.deepEqual(imported.map(pick), live.map(pick));
});

// ---------- parseCSVToEntries: parent (spectator) highlight rows ----------
// generateCSV appends parent highlights after all points (ScoringTeam=PARENT,
// empty Set/Points). The importer used to read them as "Set 1 0:0" points placed
// after the last point, so overlay timestamps went backwards and MP4 encoding
// failed ("Timestamps must be monotonically increasing").

function matchWithParents() {
  const E = 1700000000000;
  const mk = (off, setNum, a, b, setsA, setsB, team, hl, note) => ({
    timestamp: E + off, wallClock: E + off, setNum, pointsA: a, pointsB: b, setsA, setsB,
    team, correction: false, highlight: hl || false, highlightNote: note || "",
    setWon: Math.max(a, b) >= 25 && Math.abs(a - b) >= 2,
  });
  const log = [
    mk(10000, 1, 1, 0, 0, 0, "A"),
    mk(50000, 1, 2, 0, 0, 0, "A"),
    mk(90000, 1, 3, 0, 0, 0, "A", true, "Spike"),
    mk(130000, 1, 25, 1, 0, 0, "A"),
    mk(500000, 2, 0, 1, 1, 0, "B"),
    mk(540000, 2, 1, 1, 1, 0, "A"),
    mk(600000, 2, 2, 1, 1, 0, "A"),
  ];
  const parents = [
    { clientTimestamp: E + 60000, name: "Ana", note: "Great block", deleted: false }, // inside 2-0
    { clientTimestamp: E + 300000, name: null, note: "Que bien!", deleted: false },   // set break (QR screen)
    { clientTimestamp: E + 545000, name: null, note: null, deleted: false },          // inside 1-1, Anon, no note
  ];
  return { E, log, parents };
}

test("parseCSVToEntries: parent highlight rows are not read as points; entries stay in time order", () => {
  const { E, log, parents } = matchWithParents();
  const csv = helpers.generateCSV(log, E, "A", "B", "", parents);
  const res = helpers.parseCSVToEntries(csv);
  assert.ok(!res.error, res.error);
  assert.equal(res.pointLog.length, log.length, "only real points in pointLog");
  assert.equal(res.parentHighlights.length, 3);
  for (let i = 1; i < res.entries.length; i++) {
    assert.ok(res.entries[i].start >= res.entries[i - 1].start,
      "entry " + i + " starts before the previous one (" + res.entries[i].start + " < " + res.entries[i - 1].start + ")");
  }
  assert.ok(!res.entries.some((e) => e.type === "score" && e.score.includes("0 : 0") && e.set_info === "Set 1"),
    "no bogus Set 1 0:0 entries from parent rows");
  const last = res.entries[res.entries.length - 1];
  assert.ok(last.score.includes("2 : 1"), "the last real point is still shown at the end");
});

test("parseCSVToEntries: parent highlights decode name and note (Anon → no name)", () => {
  const { E, log, parents } = matchWithParents();
  const res = helpers.parseCSVToEntries(helpers.generateCSV(log, E, "A", "B", "", parents));
  // JSON compare: objects built inside the harness vm context have a different realm.
  const ph = JSON.stringify(res.parentHighlights.map((p) => [p.clientTimestamp, p.name, p.note]));
  assert.equal(ph, JSON.stringify([[60000, "Ana", "Great block"], [300000, null, "Que bien!"], [545000, null, null]]));
});

test("parseCSVToEntries: overlay entries with parent highlights match buildOverlayEntries", () => {
  const { E, log, parents } = matchWithParents();
  const csv = helpers.generateCSV(log, E, "A", "B", "", parents);
  const imported = helpers.parseCSVToEntries(csv).entries;
  const live = helpers.buildOverlayEntries(log, E, "A", "B", "", 0, parents);
  const pick = (e) => ({ type: e.type || "blank", start: e.start, end: e.end, score: e.score, hl: !!e.highlight, note: e.highlightNote || null });
  assert.deepEqual(imported.map(pick), live.map(pick));
});

test("parseCSVToEntries: imported parent highlights reach YouTube chapters", () => {
  const { E, log, parents } = matchWithParents();
  const res = helpers.parseCSVToEntries(helpers.generateCSV(log, E, "A", "B", "", parents));
  const chapters = helpers.buildYouTubeChapterList(res.pointLog, 0, "A", "B", 0, res.parentHighlights);
  assert.ok(chapters.some((c) => c.text.includes("Ana: Great block")), "parent chapter present");
  assert.ok(!chapters.some((c) => c.text.includes("0-0")), "no bogus 0-0 chapter");
});
