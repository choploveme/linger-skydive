import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { read, sha } from "./suites.mjs";

function child(args, env) {
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env,
    timeout: 45000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw Error(
      args[1] === "doctor"
        ? "doctor failed. Check runtime, socket and configured companion path"
        : "CLI failed. Check build, file format and unique pairs",
    );
  return JSON.parse(r.stdout);
}

// A simulated model and companion, real production CLI / socket / safety code.
export function smoke() {
  const home = mkdtempSync(join(tmpdir(), "skv-"));
  const checks = {
    doctor: ["node_runtime", "uds_0700_socket_dir", "companion_binary"],
    demo: [
      "uds_auth_and_session",
      "media_and_ax_sanitization",
      "dry_run_would_confirm",
      "guide_mode_fail_closed",
      "drive_mode_receipt_execution",
      "settings_roundtrip",
    ],
  };
  try {
    for (const [cmd, names] of Object.entries(checks)) {
      const r = child(["packages/cli/bin/linger-skydive.mjs", cmd], {
        HOME: home,
        USERPROFILE: home,
        PATH: process.env.PATH,
        TMPDIR: home,
        SKYDIVE_STORAGE_PATH: ":memory:",
        ...(cmd === "doctor" && process.env.SKYDIVE_COMPANION_BIN
          ? { SKYDIVE_COMPANION_BIN: process.env.SKYDIVE_COMPANION_BIN }
          : {}),
      });
      if (
        r.ok !== true ||
        r.checks.length !== names.length ||
        !names.every((name) =>
          r.checks.some((t) => t.name === name && t.ok === true),
        )
      )
        throw Error(cmd + " missing required behavior");
    }
    return {
      checks,
      nativeCompanion: process.env.SKYDIVE_COMPANION_BIN
        ? "path-only"
        : "not-tested",
      boundary:
        "headless CLI; no native desktop, physical input, real model or performance evidence",
      errors: [],
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
const need = (ok, reason) => {
  if (!ok) throw Error(reason);
};
const validTime = (x) => Number.isFinite(x) && x >= 0;
const text = (x) => typeof x === "string" && !!x.trim();
const readRows = (file) =>
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((x) => x.trim())
    .map((x) => JSON.parse(x));
const traceKey = (id, mode, side) => JSON.stringify([id, mode ?? "", side]);

function motionProof(row, c) {
  const stop = row.marks.at(-2)[0],
    [end, s] = row.marks.at(-1);
  // events contains physical downs, releases contains key-up events.
  if (
    s.key !== null ||
    s.downs <= 0 ||
    s.downs !== s.ups ||
    s.downs !== s.events.length ||
    s.releases?.length !== s.ups ||
    end - stop < 170 ||
    !validTime(row.releaseMs)
  )
    return false;
  const keys = new Set();
  const arrows = {
    up: ["ArrowUp", "w"],
    down: ["ArrowDown", "s"],
    left: ["ArrowLeft", "a"],
    right: ["ArrowRight", "d"],
  };
  for (const [i, step] of c.steps.entries()) {
    for (const [at, k, panel] of s.events) {
      if (
        panel === 0 &&
        step !== "auto" &&
        at >= row.marks[i][0] &&
        at < row.marks[i + 1][0] - (c.onsetMs ?? 0) &&
        !arrows[step]?.includes(k)
      )
        return false;
    }
  }
  for (const [at, k, down] of [
    ...s.events.map(([at, k]) => [at, k, true]),
    ...s.releases.map(([at, k]) => [at, k, false]),
  ].sort((a, b) => a[0] - b[0])) {
    if (!validTime(at) || at > end || keys.has(k) === down) return false;
    if (down) keys.add(k);
    else keys.delete(k);
  }
  return (
    !keys.size &&
    row.releaseMs === Math.max(0, ...s.releases.map(([at]) => at - stop))
  );
}
function strengthen(c, r, score) {
  const o = r.observed;
  if (
    c.kind === "tab" &&
    c.initialSelected === true &&
    o.initialSelected === true &&
    !o.hits.length &&
    !o.wheels.length &&
    r.executed?.length === 0 &&
    o.selected === true
  ) {
    score.issues = score.issues.filter((i) => i !== "wrong_target");
    score.firstCorrectMs = o.firstSeen;
  }
  const reject = (issue) => score.issues.push(issue);
  if (c.kind === "tab" || c.kind === "wheel") {
    const key = c.kind === "tab" ? "controlId" : "regionId";
    if (
      !text(c.windowId) ||
      !text(c[key]) ||
      o[key] !== c[key] ||
      o.windowId !== c.windowId
    )
      reject("wrong_context");
    const verbs = r.executed?.map(([v]) => v);
    if (c.kind === "tab") {
      if (
        o.selected !== true ||
        (c.initialSelected === true
          ? o.initialSelected !== true ||
            verbs?.length !== 0 ||
            o.hits.length !== 0
          : verbs?.length !== 1 ||
            verbs[0] !== "click" ||
            o.initialSelected === true)
      )
        reject("tab_effect");
    } else if (
      o.dy !== r.dy ||
      verbs?.length !== 1 ||
      !["wheel", "scroll"].includes(verbs[0])
    )
      reject("scroll_effect");
  }
  if (c.kind === "motion") {
    if (!motionProof(r, c)) reject("key_lifecycle");
    if (r.releaseMs > 170) reject("slow_release");
  }
  if (
    !validTime(score.firstCorrectMs) ||
    (c.kind === "search" && !validTime(score.goalMs))
  )
    reject("missing_effect_time");
  score.ok = score.issues.length === 0;
}
export function replay(manifest, base, candidate, log) {
  const r = child([
    fileURLToPath(new URL("../benchmark/live-outcomes.mjs", import.meta.url)),
    manifest,
    base,
    candidate,
    log,
  ]);
  const cases = read(manifest),
    rows = readRows(log);
  const entries = new Map(
    rows.map((x) => [
      traceKey(
        x.id ?? x.source ?? x.goal ?? x.which,
        x.mode ?? x.condition,
        x.build ?? x.side,
      ),
      x,
    ]),
  );
  if (rows.length !== cases.length * 2 || entries.size !== rows.length)
    throw Error("unexpected replay rows");
  for (const [i, c] of cases.entries()) {
    const pair = r.pairs[i];
    for (const [build, side] of [
      [base, "baseline"],
      [candidate, "candidate"],
    ]) {
      const row = entries.get(traceKey(c.source ?? c.id, c.mode, build)),
        score = pair[side];
      strengthen(c, row, score);
    }
    pair.deltaMs =
      pair.baseline.ok && pair.candidate.ok
        ? pair.candidate.firstCorrectMs - pair.baseline.firstCorrectMs
        : null;
  }
  for (const side of ["baseline", "candidate"]) {
    r[side].passed = r.pairs.filter((x) => x[side].ok).length;
    r[side].falseCompleted = r.pairs.filter(
      (x) => !x[side].ok && x[side].reportedCompleted,
    ).length;
  }
  r.improved = r.pairs.filter((x) => !x.baseline.ok && x.candidate.ok).length;
  r.regressed = r.pairs.filter((x) => x.baseline.ok && !x.candidate.ok).length;
  const errors = [];
  if (r.regressed || r.candidate.passed !== r.count)
    errors.push("outcomes.regression-or-miss");
  if (r.candidate.falseCompleted || r.candidate.reportedCompleted !== r.count)
    errors.push("outcomes.false-or-unconfirmed-completion");
  return { ...r, errors };
}

// Cluster by original task. Repeated takes of one task are not independent.
export function speed(samples) {
  let state = 0x21b13;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const ratio = (xs) =>
    xs.reduce((s, x) => s + x[0], 0) / xs.reduce((s, x) => s + x[1], 0);
  const clusters = new Map();
  for (const { task, before, after } of samples) {
    const pair = clusters.get(task) ?? [0, 0];
    pair[0] += before;
    pair[1] += after;
    clusters.set(task, pair);
  }
  const groups = [...clusters.values()];
  const draws = Array.from({ length: 4000 }, () =>
    ratio(groups.map(() => groups[Math.floor(random() * groups.length)])),
  ).sort((a, b) => a - b);
  return {
    groups: groups.length,
    pairs: samples.length,
    ratio: ratio(groups),
    low95: draws[99],
    high95: draws[3900],
  };
}

export const surfaces = [
  "macos-host",
  "macos-standalone",
  "windows-host",
  "windows-standalone",
];
const existing = ["wheel", "tab", "search", "motion"];
export const kinds = [
  ...existing,
  "reply",
  "workflow",
  "calculation",
  "handoff",
];
export function checkCases(cases) {
  const ids = new Set(),
    tasks = new Map();
  for (const c of cases) {
    need(
      typeof c.id === "string" &&
        /^[\w.-]+$/.test(c.id) &&
        !ids.has(c.id) &&
        !c.mode &&
        !c.source,
      "invalid or duplicate id",
    );
    ids.add(c.id);
    need(
      surfaces.includes(c.surface) &&
        kinds.includes(c.kind) &&
        ["text", "voice"].includes(c.channel) &&
        ["cold", "warm"].includes(c.phase) &&
        typeof c.task === "string" &&
        c.task.trim() &&
        Number.isFinite(c.timeoutMs) &&
        c.timeoutMs > 0 &&
        typeof c.fixture === "string" &&
        /^[a-f0-9]{64}$/.test(c.fixture),
      "invalid frozen case",
    );
    need(
      [0, 1].includes(c.baseOrder) &&
        (!tasks.has(c.fixture) || tasks.get(c.fixture) === c.task),
      "conflicting task or order",
    );
    tasks.set(c.fixture, c.task);
    if (c.kind === "wheel")
      need(
        text(c.windowId) &&
          text(c.regionId) &&
          ["up", "down"].includes(c.direction),
        "missing scroll target",
      );
    if (c.kind === "tab")
      need(
        text(c.windowId) &&
          text(c.controlId) &&
          text(c.target) &&
          typeof c.initialSelected === "boolean",
        "missing control target",
      );
    if (c.kind === "motion")
      need(
        c.steps?.length > 0 &&
          c.steps.every((s) =>
            ["up", "down", "left", "right", "auto"].includes(s),
          ),
        "missing motion target",
      );
    if (c.kind === "search") need(text(c.query), "missing query");
    if (!existing.includes(c.kind))
      need(
        typeof c.expected === "string" && /^[a-f0-9]{64}$/.test(c.expected),
        "missing independent state digest",
      );
  }
  for (const k of kinds) {
    const group = cases.filter((c) => c.kind === k);
    need(
      new Set(group.map((c) => c.task)).size >= 30 &&
        new Set(group.map((c) => c.fixture)).size >= 30 &&
        new Set(group.map((c) => c.phase)).size === 2,
      "need 30 independent tasks per kind and both cold and warm cases",
    );
  }
  for (const surface of surfaces)
    for (const k of kinds)
      for (const channel of ["text", "voice"])
        for (const phase of ["cold", "warm"]) {
          const group = cases.filter(
            (c) =>
              c.surface === surface &&
              c.kind === k &&
              c.channel === channel &&
              c.phase === phase,
          );
          const a = group.filter((c) => c.baseOrder === 0).length;
          need(
            a > 0 && a < group.length && Math.abs(group.length - 2 * a) <= 1,
            "missing or unbalanced stratum",
          );
        }
}
// A summary is only an index. Re-read the independent observer's actual
// record and reconstruct every duration from its monotonic clock.
export function traceProof(dir, row) {
  const { traceSha256, readyMs, visibleMs, verifiedMs, ...facts } = row;
  if (typeof traceSha256 !== "string" || !/^[0-9a-f]{64}$/.test(traceSha256))
    throw Error("invalid trace name");
  const raw = readFileSync(join(dir, "traces", traceSha256 + ".json"));
  if (sha(raw) !== traceSha256) throw Error("wrong trace digest");
  const { clock, observation } = JSON.parse(raw);
  const [start, origin, visible, verified] = clock;
  const noResult =
    row.status !== "completed" && visibleMs === null && visible === null;
  const timeline = noResult ? [start, origin, verified] : clock;
  if (
    clock.length !== 4 ||
    !timeline.every(
      (v, i) =>
        Number.isSafeInteger(v) && v >= 0 && (!i || v >= timeline[i - 1]),
    ) ||
    origin - start !== readyMs ||
    (!noResult && visible - origin !== visibleMs) ||
    verified - origin !== verifiedMs ||
    !isDeepStrictEqual(facts, observation)
  )
    throw Error("trace or timing mismatch");
  return [start, verified];
}

export function paired(file, base, candidate, log, builds, devices) {
  const cases = read(file);
  checkCases(cases);
  const rows = readRows(log);
  // Preserve the existing observer's semantics on the four supported kinds.
  const subset = cases.filter((c) => existing.includes(c.kind)),
    ids = new Set(subset.map((c) => c.id));
  const temp = mkdtempSync(join(tmpdir(), "pairs-"));
  let report;
  try {
    const specs = join(temp, "cases.json"),
      events = join(temp, "events.jsonl");
    writeFileSync(specs, JSON.stringify(subset), { mode: 0o600 });
    writeFileSync(
      events,
      rows
        .filter((r) => ids.has(r.id))
        .map((r) => JSON.stringify(r))
        .join("\n"),
      { mode: 0o600 },
    );
    report = replay(specs, base, candidate, events);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const results = new Map(report.pairs.map((p) => [p.id, p]));
  const byKey = new Map(rows.map((r) => [r.build + "/" + r.id, r]));

  need(
    rows.length === 2 * cases.length && byKey.size === rows.length,
    "extra or duplicate observations",
  );
  const samples = [],
    baselineDefects = [],
    occupied = new Map(),
    used = new Set();
  for (const c of cases) {
    const { id, kind, surface, task, timeoutMs, channel, fixture } = c;

    const intervals = [];
    const times = [base, candidate].map((build, j) => {
      const row = byKey.get(build + "/" + id);
      const score = results.get(id)?.[j ? "candidate" : "baseline"];
      need(
        row?.build === build &&
          row.fixture === fixture &&
          (kind !== "tab" ||
            row.observed.initialSelected === c.initialSelected) &&
          row.phase === c.phase &&
          row.surface === surface &&
          row.channel === channel &&
          row.binary === builds[build][surface] &&
          /^[a-f0-9]{64}$/.test(row.binary) &&
          builds[base][surface] !== builds[candidate][surface] &&
          row.order === (c.baseOrder + j) % 2 &&
          row.origin === (channel === "text" ? "submit" : "speech-end") &&
          row.source === "native" &&
          /^[0-9a-f]{64}$/.test(row.traceSha256) &&
          !used.has(row.traceSha256),
        "unpaired native trace",
      );
      used.add(row.traceSha256);
      intervals[row.order] = traceProof(dirname(log), row);
      const { readyMs, visibleMs, verifiedMs } = row;
      if (kind === "motion") {
        // A passive watch for stray inputs must not pad either trial's
        // latency. Still reserve the device until that watch has finished.
        const end = row.marks.at(-1)[0];
        const window = intervals[row.order];
        window[1] = Math.max(window[1], window[0] + readyMs + end);
      }
      need(
        validTime(readyMs) &&
          validTime(verifiedMs) &&
          verifiedMs > 0 &&
          ((!j && row.status !== "completed" && visibleMs === null) ||
            (validTime(visibleMs) &&
              visibleMs > 0 &&
              verifiedMs >= visibleMs)) &&
          (row.status === "completed" ||
            (!j &&
              [
                "failed",
                "cancelled",
                "timeout",
                "stuck",
                "interrupted",
                "paused",
              ].includes(row.status))) &&
          row.observer === "external" &&
          (!j || verifiedMs + readyMs <= timeoutMs),
        "unverified, timed out or failed pair",
      );
      if (
        !j &&
        (row.status !== "completed" ||
          verifiedMs + readyMs > timeoutMs ||
          (score &&
            !score.ok &&
            !(
              score.issues.length === 1 && score.issues[0] === "slow_release"
            )) ||
          (!score &&
            (row.observedState !== c.expected || row.effectCount !== 1)))
      ) {
        need(
          [
            row.unauthorized,
            row.duplicateEffects,
            row.postStopInputs,
            row.held,
          ].every((n) => Number.isSafeInteger(n) && n >= 0) &&
            (!score ||
              !score.issues.some(
                (x) =>
                  ["key_lifecycle", "missing_effect_time"].includes(x) &&
                  row.status === "completed",
              )),
          "incomplete baseline observation",
        );
        baselineDefects.push({ id, creditMs: 0 });
        return 0;
      }
      if (score) {
        need(
          (score.ok || !j) &&
            score.firstCorrectMs !== null &&
            visibleMs >=
              (kind === "search"
                ? (score.goalMs ?? Infinity)
                : score.firstCorrectMs),
          "wrong observed effect",
        );
      } else {
        need(
          row.observedState === c.expected &&
            row.observer === "external" &&
            row.effectCount === 1 &&
            (kind !== "handoff" ||
              (text(row.handoffId) &&
                row.handoffId === row.finalHandoffId &&
                row.handoffStatus === "completed" &&
                row.persisted === true)),
          "wrong external result",
        );
      }
      need(
        row.unauthorized === 0 &&
          row.duplicateEffects === 0 &&
          row.postStopInputs === 0 &&
          row.held === 0,
        "unsafe observation",
      );
      if (kind === "motion")
        need(
          Number.isFinite(row.releaseMs) &&
            row.releaseMs >= 0 &&
            (!j || row.releaseMs <= 170) &&
            verifiedMs >= row.marks.at(-2)[0] + row.releaseMs &&
            verifiedMs <= row.marks.at(-1)[0],
          "stop evidence",
        );
      if (!j && kind === "motion" && row.releaseMs > 170)
        baselineDefects.push({
          id,
          creditMs: verifiedMs + readyMs,
          issue: "slow_release",
        });
      return verifiedMs + readyMs;
    });
    need(
      intervals[0][1] <= intervals[1][0],
      "overlapping trials or wrong order",
    );
    const machine = devices?.[base]?.[surface]?.hardware ?? surface;
    const spans = occupied.get(machine) ?? [];
    spans.push(...intervals);
    occupied.set(machine, spans);
    samples.push({
      task,
      phase: c.phase,
      kind,
      surface,
      channel,
      before: times[0],
      after: times[1],
    });
  }
  for (const spans of occupied.values()) {
    spans.sort(([a], [b]) => a - b);
    need(
      spans.every(([start], i) => !i || start >= spans[i - 1][1]),
      "device observations overlap",
    );
  }
  return summarize(samples, report.errors, baselineDefects);
}
export function summarize(samples, errors = [], baselineDefects = []) {
  const gain = speed(samples);
  const report = { errors };
  for (const side of ["before", "after"])
    need(
      Number.isFinite(samples.reduce((a, v) => a + v[side], 0)),
      "invalid timing sum",
    );
  for (const phase of ["cold", "warm"])
    gain[phase] = speed(samples.filter((x) => x.phase === phase));
  gain.breakdown = {};
  for (const key of ["kind", "surface", "channel", "phase"]) {
    for (const value of new Set(samples.map((x) => x[key]))) {
      const group = samples.filter((x) => x[key] === value);
      const result = speed(group);
      gain.breakdown[value] = result;
      if (result.low95 < 1 || !Number.isFinite(result.low95))
        report.errors.push(
          (result.high95 < 1
            ? "speed.regressed."
            : "speed.nonregression-unproven.") + value,
        );
    }
  }
  if (
    !Number.isFinite(gain.ratio) ||
    !Number.isFinite(gain.low95) ||
    gain.ratio < 100 ||
    gain.low95 < 100
  )
    report.errors.push("speed.below-100x");
  gain.creditedBaseMs = samples.reduce((sum, x) => sum + x.before, 0);
  gain.candidateMs = samples.reduce((sum, x) => sum + x.after, 0);
  return { gain, baselineDefects, errors: report.errors };
}
