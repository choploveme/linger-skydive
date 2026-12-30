#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { head, census, sizeDelta } from "./size.mjs";
import { smoke, replay } from "./outcomes.mjs";
import {
  accept,
  iteration,
  assemble,
  freeze,
  history,
  historyCap,
  record,
} from "./accept.mjs";
import { sha } from "./suites.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const commands = {
  smoke: ["", smoke, "Run built doctor and demo, no real desktop."],
  size: [
    "[COMMIT]",
    (ref = head()) => ({ source: census(ref), errors: [] }),
    "Count committed production lines. Use a full SHA.",
  ],
  replay: [
    "CASES BASE CANDIDATE EVENTS",
    replay,
    "Check paired observer JSONL. Fail on regression or false completion.",
  ],
  cap: [
    "FILE",
    historyCap,
    "Check one raw CapBench report against minimum smoke limits.",
  ],
  history: [
    "DIR TAG [LONG_JSON]",
    history,
    "Diagnose 691-item and endurance files. No acceptance credit.",
  ],
  digest: [
    "FILE",
    (f) => ({ sha256: sha(readFileSync(f)), errors: [] }),
    "Hash a reviewed manifest.",
  ],
  freeze: [
    "DIR",
    freeze,
    "Create protocol.json once. Requires cases.json, model and dataset.",
  ],
  record: [
    "DIR PROTOCOL_SHA256",
    record,
    "Build and call the configured real inference endpoint. Creates a new run directory.",
  ],
  assemble: [
    "DIR PROTOCOL_SHA256",
    assemble,
    "Bind pre-existing devices.json and native observations to both run receipts. Requires independent review.",
  ],
  progress: [
    "[COMMIT]",
    (ref = head()) => ({ ...sizeDelta(ref), errors: [] }),
    "Show remaining line counts and scope review digest.",
  ],
  iteration: [
    "DIR PROTOCOL_SHA256 [COMMIT]",
    iteration,
    "Measure paired progress without certifying a release.",
  ],
  accept: [
    "DIR PROTOCOL_SHA256 REVIEW_SHA256 [COMMIT]",
    accept,
    "Check release evidence locally. Only the protected workflow can certify.",
  ],
};
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || cmd === "--help") {
  for (const [name, [params, , help]] of Object.entries(commands))
    console.log(name + " " + params + "\n    " + help);
  console.log(
    "Run from a Skydive repository root. See .cursor/skills/verify-skydive/SKILL.md. Exit 0 = selected scope passed, 1 = rejected, 2 = absent/invalid evidence.",
  );
} else {
  try {
    if (!Object.hasOwn(commands, cmd)) throw Error("unknown command");
    const [usage, run] = commands[cmd];
    const params = usage.split(" ").filter(Boolean);
    if (
      args.length > params.length ||
      args.length < params.filter((p) => !p.startsWith("[")).length
    )
      throw Error("check arguments with --help");
    if (
      !["record", "digest", "assemble"].includes(cmd) &&
      resolve(".") !== resolve(root)
    )
      throw Error("run from project root");
    const report = run(...args);
    const env = process.env;
    const protectedRun =
      cmd === "accept" &&
      env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_REF_PROTECTED === "true" &&
      env.SKYDIVE_PROTOCOL_SHA256 === args[1] &&
      env.SKYDIVE_REVIEW_SHA256 === args[2] &&
      env.SKYDIVE_CANDIDATE_SHA === args[3] &&
      !!args[3] &&
      /^\d+$/.test(env.SKYDIVE_PROOF_RUN_ID ?? "");
    if (cmd === "accept" && env.GITHUB_ACTIONS === "true" && !protectedRun)
      throw Error("protected approval pins required");
    const code = report.errors.length ? 1 : 0;
    console.log(
      JSON.stringify(
        {
          scope: cmd,
          ...report,
          accepted: false,
          ...(cmd === "accept" ? { eligible: !code } : {}),
          status: code ? "REJECT" : "PASS",
        },
        null,
        2,
      ),
    );
    process.exitCode = code;
  } catch (e) {
    // Never echo raw observations, task text, model responses, URLs, or command output.
    const reason =
      e?.constructor === Error &&
      !e.code &&
      !e.cmd &&
      /^[a-zA-Z0-9,; ._-]{1,150}$/.test(e.message)
        ? e.message
        : "missing or invalid evidence; check paths, format and commit availability";
    console.log(
      JSON.stringify({
        scope: Object.hasOwn(commands, cmd) ? cmd : "unknown",
        accepted: false,
        status: "BLOCKED",
        reason,
      }),
    );
    process.exitCode = 2;
  }
}
