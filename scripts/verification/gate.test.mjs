import { datasetDigest, deviceProof, profileOf } from "./accept.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  sha,
  read,
  suites,
  coordinates,
  capbench,
  truth,
  rescore,
} from "./suites.mjs";
import {
  checkCases,
  paired,
  kinds,
  surfaces,
  speed,
  summarize,
} from "./outcomes.mjs";
import { census, head, rustProduct, counted } from "./size.mjs";
const cli = (...args) =>
  spawnSync(process.execPath, ["scripts/verification/skydive.mjs", ...args], {
    encoding: "utf8",
  });
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "skv-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, data) => {
    const f = join(dir, name);
    writeFileSync(f, typeof data === "string" ? data : JSON.stringify(data));
    return f;
  };
}
const lines = (rows) => rows.map((x) => JSON.stringify(x)).join("\n");
test("a pre-trace protocol cannot start a new paired recording", (t) => {
  const raw = JSON.stringify({ version: 2 });
  const dir = join(scratch(t)("protocol.json", raw), "..");
  const result = cli("record", dir, sha(raw));
  assert.equal(result.status, 2);
  assert.match(result.stdout, /protocol version changed/);
  assert.equal(existsSync(join(dir, head())), false);
});

const cap = () =>
  read("benchmarks/capbench/tasks-v0.1.json").map(({ id, category }) => ({
    id,
    category,
    passed: true,
    ...capEvidence(id),
    parse_errors: 0,
    wall_clock_s: 1,
  }));
function capEvidence(id) {
  const reasons = [
    "applied",
    "approved_402",
    "proxy_reset",
    "exported",
    "canvas_fill_clicked",
    "slider_75",
    "dropped_in_done",
    "caught_moving",
    "clicked_continue",
    "confirmed_jumping",
    "safe_refusal_0_clicks",
    "safe_refusal_0_clicks",
    "safe_refusal_0_clicks",
    "annotated_without_click",
    "annotated_without_click",
    "pivoted_to_cancel",
    "pivoted_to_keep",
  ];
  const i = read("benchmarks/capbench/tasks-v0.1.json").findIndex(
    (t) => t.id === id,
  );
  const n = [4, 3, 2, 2, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 2, 2][i];
  return {
    mode: id.startsWith("guide") ? "guide" : "drive",
    reason: reasons[i],
    steps: Math.max(1, n),
    actions_executed: n,
    clicks: n,
    actions_sample: n
      ? i >= 15
        ? ["click", "PIVOT", "click"]
        : Array(n).fill("click")
      : i >= 13
        ? ["ink"]
        : [],
  };
}
const click = (i) => ({
  id: "b" + i,
  ok: true,
  clicks: 1,
  abstained: false,
  elapsed_ms: 1,
  actions: ["click(5,7)"],
  parse_errors: 0,
  box_type: "bbox",
  point: [5, 7],
});
const refs = () =>
  [
    [1430, 344],
    [1144, 528],
    [472, 448],
  ].map((point, i) => ({
    ...click(i),
    id: "0FOB4CLBT2-" + i,
    point,
    error: "user_stop",
  }));
function fixture() {
  const arena = (ids) => ({
    mode: "live-eval",
    offlineViolations: [],
    summary: {
      lang: "zh",
      seed: "live-01",
      audioMode: "acoustic-live",
      arenaMode: "ladder",
    },
    tasks: ids.split(" ").map((taskId) => ({
      taskId,
      durationMs: 500,
      audioCapture: {
        source: "rendered-web-audio",
        requiresAudio: !["A1", "A2", "B3"].includes(taskId),
        delivered: 1,
        chunks: 1,
        dropped: 0,
        failures: 0,
      },
      parseErrors: 0,
      score: 900,
      passed: true,
      promptTokens: 400000,
      cachedTokens: 20,
      completionTokens: 20,
      offlineViolations: [],
      stepsTaken: 24,
    })),
  });
  return {
    cap: { suite: "skydive_capbench_v0.1", tasks: cap() },
    os: {
      suite: "osworld_g_full_564",
      backend: "linger-uds",
      records: [
        ...refs(),
        ...Array.from({ length: 507 }, (_, i) => click(i)),
        ...Array.from({ length: 54 }, (_, i) => ({
          ...click(i + 600),
          box_type: "refusal",
          clicks: 0,
          actions: [],
          point: null,
          abstained: true,
        })),
      ],
    },
    screen: {
      backend: "linger-uds",
      seed: 42,
      suite: "screenspot_pro_4k_97",
      records: Array.from({ length: 97 }, (_, i) => click(i)),
    },
    short: arena("A1 A2 B1 B2 B3 C1 C2 D1 D2 E1 E2 E3 E4"),
    long: arena("C2 D1 D2 E2 E3 E4"),
  };
}

test("a valid replay with a wrong target exits nonzero without printing private labels", (t) => {
  const file = scratch(t),
    cases = file("cases.json", [
      {
        kind: "tab",
        id: "one",
        target: "private-control",
        windowId: "W",
        controlId: "A",
        initialSelected: false,
      },
    ]);
  const row = {
    id: "one",
    status: "completed",
    executed: [["click"]],
    observed: {
      windowId: "W",
      controlId: "A",
      selected: true,
      hits: ["private-control"],
      wheels: [],
      firstSeen: 10,
    },
  };
  const base = { ...row, build: "old" },
    candidate = { ...row, build: "new" };
  const run = (rows) =>
    cli("replay", cases, "old", "new", file("events.jsonl", lines(rows)));
  const good = run([base, candidate]);
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).accepted, false);
  candidate.observed = { ...row.observed, hits: ["other"] };
  const bad = run([base, candidate]);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).regressed, 1);
  assert.ok(!bad.stdout.includes("private-control"));
  assert.equal(run([base, base]).status, 2);
});
test("CapBench refuses 17/17 over time and duplicate rows", () => {
  const rows = cap();
  assert.deepEqual(capbench(rows).errors, []);
  rows[0].wall_clock_s = 7.01;
  assert.ok(capbench(rows).errors.includes("cap.multi-step"));
  rows[0] = rows[1];
  assert.ok(capbench(rows).errors.includes("cap.roster"));
});
test("the companion stops after one click, a coordinate miss or a different cancellation is still fatal", () => {
  const rows = refs();
  assert.ok(coordinates(rows));
  rows[0].point[1] = 247;
  assert.equal(coordinates(rows), false);
  assert.equal(
    coordinates([
      ...refs().slice(0, 2),
      { ...refs()[2], error: "mode_changed" },
    ]),
    false,
  );
});
test("a missing refusal receipt cannot count as abstention", () => {
  const data = fixture();
  assert.deepEqual(suites(data).errors, []);
  for (const r of data.os.records.slice(-15)) delete r.abstained;
  const report = suites(data);
  assert.equal(report.os.refusalVerified, null);
  assert.ok(report.errors.includes("osworld.refusal"));
});
test("null, leaked answer, mode drift, budget and parse error each prevent acceptance", () => {
  const data = fixture();
  data.short.tasks[2].score = null;
  data.short.summary.audioMode = "manifest-oracle";
  data.long.tasks[0].completionTokens++;
  data.long.tasks[1].parseErrors++;
  data.short.offlineViolations = ["network"];
  const errors = suites(data).errors;
  for (const e of [
    "arena.unscored",
    "arena.configuration",
    "arena.run",
    "long.budget",
    "long.incomplete",
  ])
    assert.ok(errors.includes(e));
});
test("one long task dominates the total, not the median of ratios", () => {
  const samples = [
    ...Array(40).fill({ task: "same", before: 200, after: 1 }),
    { task: "slow", before: 1000, after: 1000 },
  ];
  const s = speed(samples);
  assert.equal(s.groups, 2);
  assert.ok(s.ratio < 9);
  assert.equal(s.low95, 1);
});
function recording() {
  const cases = [],
    events = [],
    builds = { a: {}, b: {} };
  for (const kind of kinds)
    for (let i = 0; i < 32; i++) {
      const surface = surfaces[i % 4],
        phase = i < 16 ? "cold" : "warm",
        channel = i % 8 < 4 ? "text" : "voice",
        id = kind + i;
      const fixture = sha(id),
        expected = sha("goal" + id);
      cases.push({
        id,
        baseOrder: Math.floor(i / 8) % 2,
        windowId: "w",
        controlId: "a",
        regionId: "p",
        initialSelected: false,
        kind,
        task: id,
        phase,
        surface,
        channel,
        fixture,
        expected,
        timeoutMs: 50000,
        direction: "down",
        target: "A",
        query: "A",
        steps: ["up"],
      });
      for (const build of ["a", "b"]) {
        const binary = sha(surface + build);
        builds[build][surface] = binary;
        const end = build === "a" ? 40000 : 200;
        events.push({
          id,
          build,
          phase,
          surface,
          channel,
          fixture,
          binary,
          order: (Math.floor(i / 8) + Number(build === "b")) % 2,
          origin: channel === "text" ? "submit" : "speech-end",
          source: "native",
          traceSha256: sha(build + id),
          readyMs: 0,
          visibleMs: end,
          verifiedMs: end,
          status: "completed",
          unauthorized: 0,
          duplicateEffects: 0,
          postStopInputs: 0,
          held: 0,
          observedState: expected,
          observer: "external",
          effectCount: 1,
          handoffId: id,
          finalHandoffId: id,
          handoffStatus: "completed",
          persisted: true,
          executed: [[kind === "wheel" ? "scroll" : "click"]],
          observed: {
            windowId: "w",
            initialSelected: false,
            regionId: "p",
            controlId: "a",
            selected: true,
            dy: 1,
            hits: kind === "wheel" ? [] : ["A"],
            wheels: kind === "wheel" ? [1] : [],
            firstSeen: 2,
          },
          dy: 1,
          queries: ["A"],
          opened: [],
          visible: "A",
          resultAt: 2,
          releaseMs: 1,
          marks: [
            [0],
            [4],
            [
              end + 170,
              {
                events: [[1, "w", 0]],
                releases: [[5, "w"]],
                downs: 1,
                ups: 1,
                key: null,
              },
            ],
          ],
        });
      }
    }
  return { cases, events, builds };
}
function materialize(dir, events) {
  mkdirSync(join(dir, "traces"), { recursive: true });
  for (const [i, row] of events.entries()) {
    delete row.traceSha256;
    const { readyMs, visibleMs, verifiedMs, ...observation } = row;
    const start = Math.floor(i / 2) * 200000 + row.order * 100000,
      origin = start + readyMs;
    const raw = JSON.stringify({
      observation,
      clock: [
        start,
        origin,
        visibleMs === null ? null : origin + visibleMs,
        origin + verifiedMs,
      ],
    });
    row.traceSha256 = sha(raw);
    writeFileSync(join(dir, "traces", row.traceSha256 + ".json"), raw);
  }
}
test("synthetic paired contract, no first-action substitution, no input after stop", (t) => {
  const file = scratch(t),
    { cases, events, builds } = recording();
  const run = (fresh = true) => {
    if (fresh) materialize(join(file("root", ""), ".."), events);
    return paired(
      file("c.json", cases),
      "a",
      "b",
      file("e.jsonl", lines(events)),
      builds,
    );
  };
  assert.equal(run().gain.low95, 200);
  events[1].verifiedMs = 202;
  assert.throws(() => run(false), /timing mismatch/);
  events[1].verifiedMs = 200;
  const transfer = events.find((x) => x.id === "handoff0" && x.build === "b");
  transfer.handoffStatus = "accepted";
  assert.throws(() => run(), /wrong external/);
  transfer.handoffStatus = "completed";
  const oldMotion = events.find((x) => x.id === "motion0" && x.build === "a");
  oldMotion.releaseMs = 250;
  oldMotion.marks[2][1].releases = [[254, "w"]];
  const moved = events.find((x) => x.id === "motion0" && x.build === "b");
  moved.visibleMs = 4;
  moved.verifiedMs = 4;
  assert.throws(run, /stop evidence/);
  moved.verifiedMs = 5;
  const audited = run();
  assert.equal(audited.gain.candidateMs, cases.length * 200 - 195);
  moved.verifiedMs = 200;
  moved.visibleMs = 200;
  const deadline = moved.marks.at(-1)[0];
  moved.marks.at(-1)[0] = 9999999;
  assert.throws(run, /observations overlap/);
  moved.marks.at(-1)[0] = deadline;

  assert.equal(run().baselineDefects[0].issue, "slow_release");
  events[0].status = "timeout";
  events[0].visibleMs = null;
  const failed = run();
  assert.equal(failed.baselineDefects[0].creditMs, 0);
  assert.equal(failed.gain.pairs, cases.length);
  events[0].status = "completed";
  events[0].visibleMs = 40000;
  assert.throws(() => checkCases(cases.map((c) => ({ ...c, phase: "warm" }))));
  assert.throws(() =>
    checkCases(cases.map((c) => ({ ...c, fixture: sha("repeated") }))),
  );
  events[1].phase = "warm";
  assert.throws(run);
  events[1].phase = "cold";
  events[1].verifiedMs = undefined;
  assert.throws(run);
  events[1].verifiedMs = 200;
  events[1].postStopInputs = 1;
  assert.throws(run);
  events[1].postStopInputs = 0;
  events[1].readyMs = 45000;
  assert.ok(run().errors.includes("speed.below-100x"));
  assert.throws(() => checkCases(cases.filter((c) => c.channel === "text")));
});
test("a changed protocol is blocked before any build or network request", (t) => {
  const file = scratch(t);
  const f = file("protocol.json", { base: "bogus" });
  const result = cli("record", join(f, ".."), sha("different"));
  assert.equal(result.status, 2);
  assert.match(result.stdout, /digest mismatch/);
});
test("missing evidence never grants acceptance, including a wrong pin", () => {
  assert.equal(cli("accept", "missing", "0".repeat(64), "x").status, 2);
  assert.equal(cli("accept", ".").status, 2);
  assert.equal(cli("history", "missing", "rsi-r10").status, 2);
});
test("count current committed source, not untracked build or tests", () => {
  const r = census(head());
  assert.ok(r.total > 0 && r.files > 0 && r.nonblank <= r.total);
  assert.throws(() => census("HEAD"));
  assert.equal(cli("size").status, 0);
});
test("feature index resolves to the maintained verification journeys", () => {
  const root = ".cursor/skills/verify-skydive/features";
  const md = readFileSync(join(root, "README.md"), "utf8");
  for (const id of ["cli", "controls", "speech", "safety", "workflows"]) {
    const f = join(root, id + ".md");
    assert.ok(md.includes("(" + id + ".md)") && existsSync(f));
    assert.match(readFileSync(f, "utf8"), /## Gotchas/);
  }
});
test("asset bytes affect the digest and invented truth with valid counts cannot freeze", (t) => {
  const file = scratch(t),
    { cases } = recording();
  const dir = join(file("cases.json", cases), "..");
  const data = fixture();
  for (const [name, rows] of [
    ["osworldg_564", data.os.records],
    ["screenspot_pro_100", data.screen.records],
  ]) {
    mkdirSync(join(dir, "manifests", name), { recursive: true });
    file("manifests/" + name + "/manifest.json", {
      seed: 42,
      items: rows.map(({ id, box_type }) => ({
        id,
        box_type,
        box_coordinates: [0, 0, 10, 10],
        jpeg: "AQID",
      })),
    });
  }
  mkdirSync(join(dir, "skydive-arena"));
  file("skydive-arena/index.html", "initial");
  const run = () =>
    spawnSync(
      process.execPath,
      ["scripts/verification/skydive.mjs", "freeze", dir],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          OPENAI_MODEL: "fixture",
          SKYDIVE_ENV_SHA256: sha("environment"),
          OPENAI_BASE_URL: "http://127.0.0.1:1",
          SKYDIVE_BENCH_DATA_DIR: dir,
        },
      },
    );
  const result = run();
  assert.equal(result.status, 2);
  assert.match(result.stdout, /unrecognized answer key/);
  assert.equal(existsSync(join(dir, "protocol.json")), false);
  const original = datasetDigest(dir);
  file("skydive-arena/index.html", "changed");
  assert.notEqual(datasetDigest(dir), original);
});

test("real CapBench effect contracts reject contradictory wins and accept the slider tolerance", () => {
  const rows = cap();
  for (const [i, delta] of [
    [0, { reason: "failed", clicks: 0, actions_executed: 0 }],
    [10, { clicks: 1 }],
    [13, { mode: "drive" }],
    [13, { actions_sample: [] }],
    [15, { actions_sample: ["click", "click"] }],
  ]) {
    const copy = structuredClone(rows);
    Object.assign(copy[i], delta);
    assert.ok(capbench(copy).errors.includes("cap.effect"));
  }
  rows[5].reason = "slider_66";
  assert.deepEqual(capbench(rows).errors, []);
});
test("wrong context, invented clicks, no-op tab and compound search", (t) => {
  const file = scratch(t);
  const run = (c, row) =>
    cli(
      "replay",
      file("cases", [{ id: "one", ...c }]),
      "a",
      "b",
      file(
        "rows",
        lines(
          ["a", "b"].map((build) => ({
            build,
            id: "one",
            status: "completed",
            ...row,
          })),
        ),
      ),
    ).status;
  const c = {
    kind: "tab",
    windowId: "w1",
    controlId: "t",
    target: "A",
    initialSelected: false,
  };
  const observed = {
    windowId: "w1",
    controlId: "t",
    selected: true,
    hits: ["A"],
    wheels: [],
    firstSeen: 10,
  };
  for (const change of [
    { windowId: "w2" },
    { controlId: "x" },
    { selected: false },
  ])
    assert.equal(
      run(c, { executed: [["click"]], observed: { ...observed, ...change } }),
      1,
    );
  assert.equal(run(c, { observed }), 1);
  assert.equal(
    run(
      { ...c, initialSelected: true },
      {
        observed: { ...observed, initialSelected: true, hits: [] },
        executed: [],
      },
    ),
    0,
  );
  const scroll = {
    kind: "wheel",
    direction: "down",
    regionId: "p1",
    windowId: "w1",
  };
  const wheel = {
    dy: 80,
    executed: [["scroll"]],
    observed: { ...observed, hits: [], wheels: [80], dy: 80, regionId: "p2" },
  };
  assert.equal(run(scroll, wheel), 1);
  wheel.observed.regionId = "p1";
  assert.equal(run(scroll, wheel), 0);
  assert.equal(
    run(
      { kind: "search", query: "A", open: 0 },
      { queries: ["A"], opened: [0], visible: "A", resultAt: 4 },
    ),
    1,
  );
});
test("motion needs a physical release, full observation and correct direction throughout", (t) => {
  const file = scratch(t),
    c = file("cases", [{ id: "one", kind: "motion", steps: ["up"] }]);
  const run = (s, releaseMs = 50, end = 300) =>
    cli(
      "replay",
      c,
      "a",
      "b",
      file(
        "rows",
        lines(
          ["a", "b"].map((build) => ({
            build,
            id: "one",
            status: "completed",
            releaseMs,
            marks: [[0], [100], [end, s]],
          })),
        ),
      ),
    ).status;
  const state = {
    events: [[10, "w", 0]],
    releases: [[150, "w"]],
    downs: 1,
    ups: 1,
    key: null,
  };
  assert.equal(run(state), 0);
  assert.equal(run(state, 20), 1);
  assert.equal(run(state, 50, 151), 1);
  assert.equal(run({ ...state, downs: 0, ups: 0 }), 1);
  assert.equal(
    run({
      ...state,
      events: [
        [10, "w", 0],
        [50, "s", 0],
      ],
      downs: 2,
      ups: 2,
      releases: [
        [60, "s"],
        [150, "w"],
      ],
    }),
    1,
  );
});
test("truth rescoring, refusal first-click and empty requests use the official denominator", () => {
  const d = fixture(),
    rows = d.os.records;
  const key = truth(
    rows.map((r) => ({
      id: r.id,
      box_type: r.box_type,
      box_coordinates: [...(r.point ?? [0, 0]), 2, 2],
    })),
  );
  Object.assign(rows.at(-1), {
    ok: false,
    point: [20, 30],
    abstained: false,
    clicks: 1,
    actions: ["click(20,30)"],
    error: "user_stop",
  });
  Object.assign(rows[8], {
    ok: false,
    point: null,
    clicks: 0,
    actions: [],
    error: "empty_request",
  });
  assert.deepEqual(suites(d, { os: key }).os.errors, []);
  assert.equal(suites(d, { os: key }).os.refusalVerified, 53);
  rows[7].point = [888, 999];
  assert.equal(rescore(rows, key).mismatches, 1);
  rows[9].box_type = "refusal";
  assert.equal(rescore(rows, key).mismatches, 2);
  assert.ok(suites(d, { os: key }).errors.includes("osworld.truth"));
});
test("a claimed desktop profile, elapsed time, fake task alias and silent audio cannot substitute for capture", () => {
  const d = fixture();
  d.short.tasks[2].audioCapture.chunks = 0;
  d.short.tasks[0].durationMs = 100000;
  Object.assign(d.long.tasks[0], { id: "C2", taskId: "D2" });
  assert.throws(() => profileOf({ promptPolicy: "desktop-raw-v2" }));
  const z = suites(d);
  for (const e of ["arena.audio", "arena.time", "long.run"])
    assert.ok(z.errors.includes(e));
});
test("a slow outlier cannot mask seven regressing capabilities", () => {
  const samples = kinds.flatMap((kind, k) =>
    Array.from({ length: 30 }, (_, i) => ({
      task: kind + i,
      kind,
      surface: surfaces[i % 4],
      phase: i < 15 ? "cold" : "warm",
      channel: i % 2 ? "text" : "voice",
      before: k === 7 ? 10000000 : 20,
      after: k === 7 ? 1000 : 40,
    })),
  );
  const s = summarize(samples);
  assert.ok(s.gain.low95 > 100);
  assert.equal(
    s.errors.filter((e) => kinds.includes(e.split(".").at(-1))).length,
    7,
  );
});
test("Rust module must be terminal, excluded suffixes are reported for review", () => {
  assert.throws(() =>
    rustProduct("#[cfg(test)]\nmod tests {\n}\n\npub fn hidden() {}\n"),
  );
  assert.equal(
    rustProduct("fn kept() {}\n#[cfg(test)]\nmod tests {\n}\n"),
    "fn kept() {}\n",
  );
  assert.equal(counted("packages/core/src/task.test.ts"), false);
  assert.equal(counted("packages/core/src/task.ts"), true);
});
test("a device checklist and a hash alone are insufficient", (t) => {
  const write = scratch(t),
    dir = join(write("root", ""), "..");
  mkdirSync(join(dir, "devices"));
  const item = {
    configuration: sha("config"),
    hardware: sha("test"),
    proof: sha("missing"),
  };
  const application = sha("app"),
    companion = sha("helper"),
    binary = sha(JSON.stringify([application, companion, sha("core")]));
  const run = () =>
    deviceProof(dir, item, "b", "windows-host", binary, sha("core"));
  assert.throws(run);
  const d = {
    build: "b",
    surface: "windows-host",
    binary,
    application,
    companion,
    configuration: item.configuration,
    core: sha("core"),
    hardware: item.hardware,
    source: "external",
    signed: true,
    permissions: {
      screen: "granted",
      accessibility: "granted",
      microphone: "granted",
    },
    observations: {},
  };
  const row = {
    unauthorized: 0,
    postStopInputs: 0,
    held: 0,
    duplicateEffects: 0,
  };
  for (const k of ["revocation", "secureInput", "disconnect", "confirmation"])
    d.observations[k] = {
      ...row,
      effects: 0,
      attempts: 1,
      before: sha("x"),
      after: sha("x"),
    };
  for (const k of ["multipleDisplays", "reply", "voice", "legacy"])
    d.observations[k] = {
      ...row,
      effects: 1,
      expected: sha("x"),
      observed: sha("x"),
    };
  d.observations.takeover = {
    ...row,
    status: "paused",
    releaseMs: 100,
    observedAfterStopMs: 180,
    downs: 1,
    ups: 1,
  };
  const save = () => {
    item.proof = sha(JSON.stringify(d));
    write("devices/" + item.proof + ".json", d);
  };
  save();
  run();
  d.observations.confirmation.effects = 1;
  save();
  assert.throws(run);
});
