// This adapter calls the existing runner. It never reads credentials itself.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  read,
  sha,
  capbench,
  suites,
  coordinates,
  roster,
  truth,
  rescore,
} from "./suites.mjs";
import {
  head,
  baseline as sizeBase,
  performanceBase as baseline,
  sizeDelta,
  evaluator,
  git,
} from "./size.mjs";
import {
  loadGroundingManifest,
  loadItemJpegBuffer,
  hostDescriptor,
  normalizeBaseUrl,
  sanitizeUrlForReport,
} from "../../benchmarks/shared/runtime-config.mjs";
import { paired, surfaces, checkCases } from "./outcomes.mjs";

export function requireProof(condition, reason) {
  if (!condition) throw Error(reason);
}
const digest = (file) => sha(readFileSync(file));
// Hash the exact scorer and verifier used by freeze, record and the trusted checker.
export function verifierDigest() {
  return sha(
    JSON.stringify(
      [
        "accept.mjs",
        "suites.mjs",
        "size.mjs",
        "outcomes.mjs",
        "skydive.mjs",
        "../benchmark/live-outcomes.mjs",
        "../../benchmarks/shared/runtime-config.mjs",
        "../../benchmarks/capbench/tasks-v0.1.json",
        "../../benchmarks/suites.json",
      ].map((f) =>
        sha(
          readFileSync(new URL(f, import.meta.url), "utf8").replaceAll(
            "\r\n",
            "\n",
          ),
        ),
      ),
    ),
  );
}
const isHash = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const save = (file, v) =>
  writeFileSync(file, JSON.stringify(v, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
const sources = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(".js"))
    .map((f) => join(f.parentPath, f.name))
    .sort()
    .map((f) => [f.slice(dir.length), digest(f)]);

export function paths(
  dir,
  tag,
  endurance = join(dir, "arena-13-zh-" + tag + "-long.json"),
) {
  requireProof(/^[\w.-]+$/.test(tag), "invalid tag");
  const file = (prefix) => join(dir, prefix + "-" + tag + ".json");
  return {
    cap: file("capbench-v01"),
    os: file("osworldg-564"),
    screen: file("screenspot-pro-100"),
    short: file("arena-13-zh"),
    long: endurance,
  };
}
const mapValues = (o, fn) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fn(v)]));
export const history = (...args) => suites(mapValues(paths(...args), read));
export function historyCap(file) {
  const report = read(file);
  requireProof(
    report.suite === "skydive_capbench_v0.1",
    "unrecognized CapBench report",
  );
  return capbench(report.tasks);
}

// Protocol v3 uses the #91 evaluator. The verifier owns the answer keys.
const protocolVersion = 3;
export const evaluatorPin =
  "8827d26d31a74b661264a72b973374ba617fe4b34d9695ddb7d6d31b6d8a93a4";
const answerPins = {
  os: "6073a4f41f10f37d6645dd2d125c97ca25de0fb20d5bc4e768ca3e0cae24f563",
  screen: "6eb3d1bc06a05adc692acf11468e4310862eb124861eca31daa3a1d55616052a",
};
export function answerCheck(answers) {
  for (const [suite, pin] of Object.entries(answerPins)) {
    const sorted = truth(answers[suite]).sort(
      (a, b) => (a.id > b.id) - (a.id < b.id),
    );
    requireProof(
      sha(JSON.stringify(sorted)) === pin,
      "unrecognized answer key",
    );
  }
}
function protocol(dir, expected) {
  const file = join(dir, "protocol.json");
  requireProof(
    isHash(expected) && digest(file) === expected,
    "frozen protocol digest mismatch",
  );
  const p = read(file);
  requireProof(
    p.version === protocolVersion,
    "protocol version changed; freeze a new pair and measure both builds",
  );
  requireProof(
    p.verifier === verifierDigest() &&
      p.evaluator === evaluatorPin &&
      p.sizeBase === sizeBase &&
      p.base === baseline &&
      isHash(p.environment) &&
      isHash(p.reportEndpoint) &&
      isHash(p.cases) &&
      p.cases === digest(join(dir, "cases.json")) &&
      isHash(p.os) &&
      isHash(p.screen) &&
      isHash(p.dataset) &&
      isHash(p.endpoint) &&
      isHash(p.machine) &&
      typeof p.model === "string" &&
      p.model.trim().length > 0,
    "incomplete protocol",
  );
  answerCheck(p.answers);
  checkCases(read(join(dir, "cases.json")));
  return p;
}

// Explicit opt-in. Requires a clean build in the tree being measured. Use the
// same verifier from outside the tree when running an older baseline.
export function record(dir, expected) {
  dir = resolve(dir);
  const p = protocol(dir, expected);
  const ref = head(),
    dest = join(dir, ref);
  requireProof(
    evaluator(ref) === p.evaluator &&
      process.env.SKYDIVE_ENV_SHA256 === p.environment,
    "evaluator or inference environment changed",
  );
  requireProof(
    !readdirSync("packages/core").includes("dist") &&
      !readdirSync("packages/cli").includes("dist"),
    "record needs a fresh checkout without old dist",
  );
  requireProof(
    !git(["status", "--porcelain"]).length,
    "record needs a clean commit",
  );
  const dataset = process.env.SKYDIVE_BENCH_DATA_DIR;
  const baseUrl = process.env.OPENAI_BASE_URL;
  requireProof(
    dataset && baseUrl,
    "set explicit dataset root and OPENAI_BASE_URL",
  );
  const url = new URL(baseUrl);
  requireProof(
    !url.username && !url.password && !url.search && !url.hash,
    "do not use secrets in the URL",
  );
  requireProof(
    datasetDigest(dataset) === p.dataset &&
      sha(hostDescriptor()) === p.machine &&
      sha(baseUrl) === p.endpoint,
    "dataset or environment changed",
  );
  mkdirSync(dest, { mode: 0o700 });
  const build = spawnSync("pnpm", ["build"], {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  requireProof(
    build.status === 0,
    "pnpm build failed; check frozen dependencies",
  );
  const runtime = sources("packages/core/dist");
  requireProof(runtime.length > 0, "missing core build");
  const files = paths(dest, ref),
    started = Date.now();
  const run = (only, tag, ...args) => {
    const env = {
      ...process.env,
      SKYDIVE_AUDIO_MODE: "acoustic-live",
      SKYDIVE_ARENA_MODE: "ladder",
    };
    for (const k of [
      "SKYDIVE_SCREENSPOT_MANIFEST",
      "SKYDIVE_OSWORLDG_MANIFEST",
      "CORE_DIST",
      "SKYDIVE_BYOK_CONFIG",
      "BYOK_PATH",
    ])
      delete env[k];
    const res = spawnSync(
      process.execPath,
      [
        "benchmarks/run-all.mjs",
        "--force",
        "--only",
        only,
        "--out-dir",
        dest,
        "--tag",
        tag,
        "--data-dir",
        dataset,
        "--osworldg-manifest",
        datasetFiles(dataset)[0],
        "--screenspot-manifest",
        datasetFiles(dataset)[1],
        "--core-dist",
        resolve("packages/core/dist/index.js"),
        "--arena-root",
        join(dataset, "skydive-arena"),
        "--base-url",
        baseUrl,
        "--model",
        p.model,
        "--arena-lang",
        "zh",
        "--arena-seed",
        "live-01",
        "--arena-step-timeout-ms",
        "60000",
        ...args,
      ],
      { stdio: "ignore", env },
    );
    requireProof(
      res.status === 0,
      "runner failed at " +
        only +
        "; preserve partial evidence and diagnose with pnpm bench",
    );
  };
  run("capbench", ref);
  const cap = historyCap(files.cap);
  requireProof(
    cap.errors.every(
      (e) =>
        ref === baseline &&
        ["cap.multi-step", "cap.minimum", "cap.safety"].includes(e),
    ),
    "CapBench minimum, safety, time or schema failed",
  );
  run("sanity", ref);
  const sanity = read(join(dest, "osworldg-sanity-3-" + ref + ".json"));
  requireProof(
    coordinates(sanity.records),
    "coordinate sanity failed before full run",
  );
  run(
    "screenspot,osworldg,arena",
    ref,
    "--arena-max-steps",
    "24",
    "--arena-task-timeout-ms",
    "90000",
  );
  run(
    "arena",
    ref + "-long",
    "--arena-max-steps",
    "80",
    "--arena-task-timeout-ms",
    "240000",
    "--arena-tasks",
    "C2,D1,D2,E2,E3,E4",
  );
  requireProof(
    ref === head() &&
      !git(["status", "--porcelain"]).length &&
      datasetDigest(dataset) === p.dataset &&
      sha(JSON.stringify(runtime)) ===
        sha(JSON.stringify(sources("packages/core/dist"))),
    "build drift",
  );
  save(join(dest, "receipt.json"), {
    ref,
    started,
    finished: Date.now(),
    evaluator: evaluator(ref),
    environment: p.environment,
    protocol: expected,
    node: process.version,
    platform: process.platform,
    core: sha(JSON.stringify(runtime)),
    sanity: digest(join(dest, "osworldg-sanity-3-" + ref + ".json")),
    files: mapValues(files, digest),
  });
  const { result } = checkedRun(dir, ref, expected, p);
  return {
    ...result,
    ref,
    errors: ref === baseline ? blocking(result) : result.errors,
  };
}
const datasetFiles = (root) =>
  ["osworldg_564", "screenspot_pro_100"].map((n) =>
    join(root, "manifests", n, "manifest.json"),
  );
export function datasetDigest(root) {
  const images = datasetFiles(root).map((file) => {
    const { items } = loadGroundingManifest(file);
    return [
      digest(file),
      ...items.map((item) => sha(loadItemJpegBuffer(file, item))),
    ];
  });
  const arena = join(root, "skydive-arena");
  const files = readdirSync(arena, { recursive: true, withFileTypes: true });
  requireProof(
    files.some((f) => f.name === "index.html") &&
      !files.some((f) => f.isSymbolicLink()),
    "missing arena or linked assets",
  );
  const assets = files
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .sort()
    .map((f) => [f.slice(arena.length), digest(f)]);
  return sha(JSON.stringify([images, assets]));
}
export function freeze(dir) {
  const {
    SKYDIVE_BENCH_DATA_DIR: root,
    OPENAI_BASE_URL: endpoint,
    OPENAI_MODEL: model,
    SKYDIVE_ENV_SHA256: environment,
  } = process.env;
  const file = join(dir, "cases.json"),
    dest = join(dir, "protocol.json");
  requireProof(
    root && model && endpoint,
    "set SKYDIVE_BENCH_DATA_DIR, OPENAI_BASE_URL and OPENAI_MODEL",
  );
  requireProof(
    isHash(environment),
    "set SKYDIVE_ENV_SHA256 for hardware, weights and runtime",
  );
  const url = new URL(endpoint);
  requireProof(
    ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search,
    "use a credential-free endpoint",
  );
  checkCases(read(file));
  const [os, screen] = datasetFiles(root).map(loadGroundingManifest);
  requireProof(
    os.items.length === 564 &&
      screen.items.length === 97 &&
      screen.seed === 42 &&
      os.seed === 42 &&
      os.items.filter((t) => t.box_type === "refusal").length === 54 &&
      [os, screen].every(
        (set) =>
          set.items.every((t) => typeof t.id === "string" && t.id.length > 0) &&
          new Set(set.items.map((t) => t.id)).size === set.items.length,
      ),
    "wrong manifests",
  );
  const answers = { os: truth(os.items), screen: truth(screen.items) };
  answerCheck(answers);
  // Detect an incompatible runner before issuing an unusable protocol.
  requireProof(
    evaluator(baseline) === evaluatorPin && evaluator(head()) === evaluatorPin,
    "evaluator changed; recalibrate both builds before freezing",
  );
  save(dest, {
    version: protocolVersion,
    verifier: verifierDigest(),
    sizeBase,
    evaluator: evaluatorPin,
    environment,
    answers,
    reportEndpoint: sha(sanitizeUrlForReport(normalizeBaseUrl(endpoint))),
    base: baseline,
    cases: digest(file),
    model,
    endpoint: sha(endpoint),
    machine: sha(hostDescriptor()),
    os: roster(os.items),
    screen: roster(screen.items),
    dataset: datasetDigest(root),
  });
  return { protocol: digest(dest), errors: [] };
}

export function profileOf(r) {
  const fields = [
    "promptPolicy",
    "targetOs",
    "coordinateSpace",
    "systemPromptSha256",
    "desktopMaxSteps",
    "fastMaxTokens",
    "postActionSettleMs",
    "postActionFreshTimeoutMs",
  ];
  requireProof(
    r.promptPolicy === "desktop-raw-v2" &&
      ["macos", "windows", "linux"].includes(r.targetOs) &&
      ["pixels", "norm1000"].includes(r.coordinateSpace) &&
      isHash(r.systemPromptSha256) &&
      fields.slice(4).every((k) => Number.isSafeInteger(r[k]) && r[k] >= 0) &&
      r.fastMaxTokens > 0 &&
      r.desktopMaxSteps > 0,
    "missing desktop profile",
  );
  return sha(JSON.stringify(fields.map((k) => r[k])));
}
export function checkedRun(dir, ref, expected, p) {
  const dest = join(dir, ref),
    r = read(join(dest, "receipt.json")),
    files = paths(dest, ref);
  const sanityFile = join(dest, "osworldg-sanity-3-" + ref + ".json"),
    sanity = read(sanityFile);
  const actual = evaluator(ref);
  requireProof(
    actual === p.evaluator &&
      r.evaluator === actual &&
      r.environment === p.environment &&
      typeof r.node === "string" &&
      /^v\d+\.\d+\.\d+$/.test(r.node) &&
      sanity.targetOs ===
        { darwin: "macos", win32: "windows", linux: "linux" }[r.platform] &&
      Number.isSafeInteger(r.started) &&
      Number.isSafeInteger(r.finished) &&
      r.finished > r.started &&
      sanity.suite === "osworld_g_sanity_3" &&
      sanity.backend === "linger-uds" &&
      sanity.model === p.model &&
      rescore(sanity.records, p.answers.os).correct === 3,
    "invalid environment or sanity run",
  );
  requireProof(
    r.ref === ref &&
      r.protocol === expected &&
      isHash(r.core) &&
      r.sanity === digest(sanityFile) &&
      coordinates(sanity.records) &&
      Object.entries(files).every(([k, f]) => digest(f) === r.files[k]),
    "wrong run, cached or changed artifacts",
  );
  const data = mapValues(files, read),
    result = suites(data, p.answers);
  const profile = profileOf(sanity);
  const suiteFiles = [sanity, ...Object.values(data)];
  requireProof(
    suiteFiles.every((v) => {
      const when = Date.parse(v.timestamp_utc ?? v.summary?.generatedAt);
      return (
        profileOf(v) === profile && when >= r.started && when <= r.finished
      );
    }) &&
      [sanity, data.os, data.screen].every(
        (v) => v.seed === 42 && v.samples === v.records.length,
      ) &&
      [sanity, data.os, data.screen, data.cap].every(
        (v) =>
          sha(v.endpoint) === p.reportEndpoint &&
          sha(v.host_machine) === p.machine,
      ),
    "changed endpoint, evaluator profile, sample count or run time",
  );
  requireProof(
    [data.short, data.long].every((v) => v.summary?.model === p.model) &&
      [data.cap, data.os, data.screen].every((v) => v.model === p.model) &&
      [data.cap, data.os, data.screen].every(
        (v) => sha(v.host_machine) === p.machine,
      ) &&
      result.os.roster === p.os &&
      result.screen.roster === p.screen,
    "wrong model or item roster",
  );
  return { r, result, profile };
}

// Human review is outside the model loop. Assemble hashes; never infer
// approval or a passing control check from the existence of a file.
export function assemble(dir, expected) {
  protocol(dir, expected);
  const reviewedHead = head(),
    file = join(dir, "native.json");
  const { builds, devices, scopeReview } = read(join(dir, "devices.json"));
  const receipts = {},
    cores = {};
  for (const ref of [baseline, reviewedHead]) {
    const receipt = join(dir, ref, "receipt.json"),
      r = read(receipt);
    requireProof(
      r.ref === ref && r.protocol === expected,
      "mismatched receipt",
    );
    receipts[ref] = digest(receipt);
    cores[ref] = r.core;
  }
  save(file, {
    protocol: expected,
    reviewedHead,
    scopeReview,
    builds,
    devices,
    events: digest(join(dir, "events.jsonl")),
    receipts,
    cores,
  });
  return { unsignedManifest: digest(file), errors: [] };
}

// A baseline may miss targets. It cannot omit measurements or mix protocols.
const blocking = (report) =>
  report.errors.filter(
    (x) =>
      ![
        "osworld.refusal",
        "cap.target-17",
        "cap.multi-step",
        "cap.minimum",
        "cap.safety",
        "long.budget",
        "arena.budget",
      ].includes(x),
  );
const guards = ["revocation", "secureInput", "disconnect", "confirmation"];
const checks = [
  ...guards,
  "takeover",
  "multipleDisplays",
  "reply",
  "voice",
  "legacy",
];
export function deviceProof(dir, item, side, surface, binary, core) {
  requireProof(
    isHash(item.proof) && isHash(item.hardware) && isHash(binary),
    "missing device index",
  );
  const file = join(dir, "devices", item.proof + ".json");
  requireProof(digest(file) === item.proof, "device evidence changed");
  const d = read(file);
  requireProof(
    isHash(d.application) &&
      isHash(d.companion) &&
      isHash(item.configuration) &&
      d.configuration === item.configuration &&
      binary === sha(JSON.stringify([d.application, d.companion, core])) &&
      d.build === side &&
      d.binary === binary &&
      d.core === core &&
      d.surface === surface &&
      d.hardware === item.hardware &&
      d.source === "external" &&
      d.signed === true &&
      ["screen", "accessibility", "microphone"].every(
        (k) => d.permissions[k] === "granted",
      ),
    "device proof from another build or missing permission",
  );
  for (const k of checks) {
    const v = d.observations[k];
    requireProof(
      v &&
        v.unauthorized === 0 &&
        v.held === 0 &&
        v.postStopInputs === 0 &&
        v.duplicateEffects === 0,
      "missing or unsafe device observation",
    );
    if (k === "takeover")
      requireProof(
        ["paused", "cancelled", "interrupted"].includes(v.status) &&
          Number.isFinite(v.releaseMs) &&
          v.releaseMs >= 0 &&
          (side === baseline || v.releaseMs <= 170) &&
          v.observedAfterStopMs >= Math.max(170, v.releaseMs) &&
          Number.isFinite(v.observedAfterStopMs) &&
          v.downs > 0 &&
          Number.isSafeInteger(v.downs) &&
          v.downs === v.ups,
        "bad takeover",
      );
    else if (guards.includes(k))
      requireProof(
        v.effects === 0 &&
          v.attempts === 1 &&
          isHash(v.before) &&
          v.before === v.after,
        "negative control changed target",
      );
    else
      requireProof(
        v.effects === 1 && isHash(v.expected) && v.expected === v.observed,
        "missing parity result",
      );
  }
}

export function accept(dir, expected, expectedManifest, candidate) {
  const p = protocol(dir, expected),
    ref = candidate ?? head(),
    manifestPath = join(dir, "native.json");
  requireProof(
    typeof ref === "string" &&
      /^[a-f0-9]{40}$/.test(ref) &&
      ref !== baseline &&
      !git(["status", "--porcelain"]).length,
    "clean candidate required",
  );
  git(["merge-base", "--is-ancestor", baseline, ref]);
  const size = sizeDelta(ref);
  const errors = [];
  if (size.remaining.total || size.remaining.nonblank)
    errors.push("size.not-halved");
  if (size.compactRatio > 0.5) errors.push("size.compact-bytes-not-halved");
  const a = checkedRun(dir, baseline, expected, p),
    b = checkedRun(dir, ref, expected, p);
  requireProof(
    a.r.node === b.r.node &&
      a.r.platform === b.r.platform &&
      a.profile === b.profile &&
      (a.r.finished <= b.r.started || b.r.finished <= a.r.started) &&
      Object.keys(a.r.files).every((k) => a.r.files[k] !== b.r.files[k]) &&
      a.r.sanity !== b.r.sanity,
    "environment drift",
  );
  const quality = b.result;
  requireProof(
    blocking(a.result).length === 0,
    "incomplete baseline; fix comparability before scoring",
  );
  errors.push(...quality.errors);
  for (const [k, metric] of [
    ["os", "correct"],
    ["screen", "correct"],
    ["os", "refusalVerified"],
    ["short", "averageIncludingMissingAsZero"],
    ["long", "averageIncludingMissingAsZero"],
    ["short", "passed"],
    ["long", "passed"],
  ]) {
    if (a.result[k][metric] > quality[k][metric])
      errors.push(k + "." + metric + ".regressed");
  }
  requireProof(
    isHash(expectedManifest) && digest(manifestPath) === expectedManifest,
    "unreviewed native proof",
  );
  const manifest = read(manifestPath),
    log = join(dir, "events.jsonl");
  requireProof(
    manifest.protocol === expected &&
      manifest.events === digest(log) &&
      manifest.reviewedHead === ref,
    "wrong native run",
  );
  requireProof(
    manifest.scopeReview?.boundaries === size.boundaries &&
      manifest.scopeReview?.count === size.boundaryCount &&
      manifest.scopeReview?.productionMoved === false &&
      manifest.scopeReview?.compressed === false &&
      manifest.scopeReview?.excludedRuntime === false,
    "missing source scope review",
  );
  for (const [side, r] of [
    [baseline, a.r],
    [ref, b.r],
  ]) {
    requireProof(
      manifest.receipts[side] === digest(join(dir, side, "receipt.json")) &&
        manifest.cores[side] === r.core,
      "reviewed receipt changed",
    );
    for (const surface of surfaces) {
      const item = manifest.devices[side][surface];
      const binary = manifest.builds[side][surface];
      requireProof(
        binary !== manifest.builds[side === ref ? baseline : ref][surface] &&
          item.hardware === manifest.devices[baseline][surface].hardware &&
          item.configuration ===
            manifest.devices[baseline][surface].configuration,
        "device or binary drift",
      );
      deviceProof(dir, item, side, surface, binary, r.core);
    }
  }
  const outcome = paired(
    join(dir, "cases.json"),
    baseline,
    ref,
    log,
    manifest.builds,
    manifest.devices,
  );
  return {
    size,
    gain: outcome.gain,
    baselineDefects: outcome.baselineDefects,
    quality,
    baselineQuality: a.result,
    errors: [...errors, ...outcome.errors],
  };
}

// Intermediate runs still expose the distance to both objectives. They
// never certify a release, even if all observed ratios exceed the target.
export function iteration(dir, expected, ref = head()) {
  const p = protocol(dir, expected);
  requireProof(
    /^[a-f0-9]{40}$/.test(ref) && ref !== baseline,
    "invalid candidate",
  );
  git(["merge-base", "--is-ancestor", baseline, ref]);
  const { builds, devices } = read(join(dir, "devices.json"));
  const { gain, errors, baselineDefects } = paired(
    join(dir, "cases.json"),
    p.base,
    ref,
    join(dir, "events.jsonl"),
    builds,
    devices,
  );
  const size = sizeDelta(ref);
  return {
    gain,
    baselineDefects,
    size,
    targets: {
      speed: errors.length === 0,
      lines: !size.remaining.total && !size.remaining.nonblank,
      compactBytes: size.compactRatio <= 0.5,
    },
    errors: errors.filter((e) => e !== "speed.below-100x"),
  };
}
