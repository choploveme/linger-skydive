import { readFileSync } from "node:fs";

const data = process.argv.slice(2).flatMap((path) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line)),
);
const all = data.filter(
  (r) => r.cache === true || r.group?.startsWith("legacy-"),
);
function correct(r, key) {
  const p = r[key];
  if (!p) return false;
  if (r.gold === "not_new") return !["STOP", "NEW"].includes(p);
  if (r.group === "revision36")
    return (
      (["STOP", "CORRECT", "NEW"].includes(p) ? "revise" : "keep") === r.gold
    );
  return p === r.gold;
}
function stats(rows, key) {
  const sorted = rows
    .map((r) => r[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!sorted.length) return;
  return [0.5, 0.95].map((p) =>
    Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2)),
  );
}
const groups = {};
for (const name of new Set(all.map((r) => r.group))) {
  const rows = all.filter((r) => r.group === name);
  const count = (key) => rows.filter((r) => correct(r, key)).length;
  groups[name] = {
    n: rows.length,
    model: count("choice"),
    ...(name.startsWith("legacy-")
      ? {}
      : {
          main: count("main"),
          ...(rows.some((r) => r.expectedRoute)
            ? {
                policy: rows.filter((r) => r.expectedRoute === r.effective)
                  .length,
              }
            : {}),
          route: count("route"),
          misses: rows
            .filter((r) => !correct(r, "route"))
            .map((r) => [r.id, r.gold, r.route]),
        }),
  };
}
const arms = {};
const byId = new Map();
for (const cache of [false, true]) {
  const rows = data.filter((r) => r.cache === cache);
  if (!rows.length) continue;
  arms[cache ? "cached" : "uncached"] = {
    n: rows.length,
    errors: rows.filter((r) => r.error).length,
    ms: stats(rows, "ms"),
    primaryMs: stats(rows, "primaryMs"),
    transitions: rows.filter((r) => r.scheduling).length,
    transitionMs: stats(
      rows.map((r) => r.scheduling ?? {}),
      "ms",
    ),
    prefillMs: stats(rows, "serviceMs"),
    reused: stats(rows, "reusedTokens"),
    tokens: stats(rows, "promptTokens"),
    baseMs: stats(rows, "baseMs"),
    reusedFullPrefix: rows.filter(
      (r) => r.reusedTokens > 0 && r.reusedTokens === r.prefixTokens,
    ).length,
  };
  for (const row of rows) {
    const k = JSON.stringify([row.rep, row.group, row.id]);
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(row.choice);
  }
}
const pairs = [...byId.values()].filter((v) => v.length === 2);
const contention = {};
for (const gear of ["fast", "slow"])
  for (const arm of ["alone", "together"]) {
    const rows = data.filter((r) => r.gear === gear && r.arm === arm);
    if (rows.length)
      contention[gear + "-" + arm] = {
        n: rows.length,
        ttft: stats(rows, "ttft"),
        cached: stats(rows, "cached"),
        jevMs: stats(
          rows.map((r) => r.jev ?? {}),
          "ms",
        ),
      };
  }
const host = {};
for (const arm of ["main", "jev"]) {
  const rows = data.filter((r) => r.arm === arm && !r.recorded && !r.scenario);
  if (rows.length)
    host[arm] = {
      n: rows.length,
      active: rows.filter((r) => r.active).length,
      commands: rows.map((r) => r.commands),
      replies: rows.map((r) => r.replies.length),
      replyMs: stats(
        rows.flatMap((r) => r.replies),
        "ms",
      ),
      tts: rows.reduce((n, r) => n + r.tts, 0),
    };
}
for (const name of ["during", "after", "interrupted"]) {
  const rows = data.filter((r) => r.scenario && r.group === name);
  if (rows.length)
    host[name] = {
      n: rows.length,
      passed: rows.filter((r) => r.passed).length,
      misses: rows.filter((r) => !r.passed).map((r) => r.scenario),
    };
}
console.log(
  JSON.stringify(
    {
      groups,
      arms,
      pairs: pairs.length,
      disagreements: pairs.filter(([a, b]) => a !== b).length,
      contention,
      host,
    },
    null,
    2,
  ),
);
