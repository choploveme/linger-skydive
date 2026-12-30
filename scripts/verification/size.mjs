// The committed tree is counted, never the working directory or build output.
import { execFileSync } from "node:child_process";
import { sha } from "./suites.mjs";
// Protocol v3 pins both arms to the trace-capable runner from #91.
// Never move the original size commitment when recalibrating performance.
export const performanceBase = "6cb505caa56d648a6031a3d26f25138aba08d0ed";
export const baseline = "df8fbefcad9d048121cbb57073b63c42714e0377";
export const git = (args, input) =>
  execFileSync("git", args, {
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
export const head = () => git(["rev-parse", "HEAD"]).toString().trim();

const fileName = (line) => [
  line.slice(0, line.indexOf("\t")),
  line.slice(line.indexOf("\t") + 1),
];
export function counted(f) {
  return (
    (/^(packages\/(core|cli)\/src|native\/macos\/(Sources|AEC3)|native\/windows\/crates)\//.test(
      f,
    ) &&
      /\.(?:[cm]?[jt]sx?|rs|swift|cpp|cc|m|mm|c|h|hpp|py|go)$/.test(f) &&
      f !== "native/macos/AEC3/build-aec3.py" &&
      !f.endsWith(".test.ts") &&
      !f.includes("/FixtureApp/")) ||
    f === "scripts/standalone-voice.py"
  );
}
export function evaluator(ref) {
  if (!/^[a-f0-9]{40}$/.test(ref)) throw Error("invalid evaluator ref");
  return sha(
    git(["ls-tree", "-rz", ref, "--", "benchmarks", "scripts/benchmark"])
      .toString()
      .split("\0")
      .filter((line) => line && !line.endsWith(".md"))
      .join("\0"),
  );
}
export function rustProduct(s) {
  const split = s.split(/^#\[cfg\(test\)\]\nmod tests \{/m);
  if (
    split.length > 1 &&
    (split.length !== 2 ||
      !/^}\s*$/m.test(split[1]) ||
      split[1].slice(split[1].search(/^}/m) + 1).trim())
  )
    throw Error("review Rust test boundary");
  return split[0].replace(
    /^ *#\[cfg\(test\)\]\n *(?:const FILE_MAP_READ.*?;|fn OpenFileMappingW\([^;{}]*?\)[^;{}]*;)[ ]*\n/gm,
    "",
  );
}
export function census(ref) {
  if (!/^[a-f0-9]{40}$/.test(ref)) throw Error("use a full commit ID");
  const lines = git(["ls-tree", "-rz", ref])
    .toString()
    .split("\0")
    .filter(Boolean);
  const inputs = lines.map(fileName).filter(([, f]) => counted(f));
  if (!inputs.length || inputs.some(([meta]) => !meta.startsWith("100")))
    throw Error("invalid source tree");
  const raw = git(
    ["cat-file", "--batch"],
    inputs.map(([m]) => m.split(" ")[2] + "\n").join(""),
  );
  let offset = 0,
    total = 0,
    compactBytes = 0,
    nonblank = 0;
  for (const [, file] of inputs) {
    const end = raw.indexOf(10, offset);
    const size = Number(raw.toString("utf8", offset, end).split(" ")[2]);
    if (end < 0 || !Number.isSafeInteger(size))
      throw Error("truncated git output");
    let s = raw
      .toString("utf8", end + 1, end + 1 + size)
      .replaceAll("\r\n", "\n");
    offset = end + size + 2;
    if (file.endsWith(".rs")) s = rustProduct(s);
    if (s.includes("\0")) throw Error("binary in source tree");
    compactBytes += Buffer.byteLength(s.replace(/\s/g, ""));
    const rows = s.split("\n");
    if (!rows.at(-1)) rows.pop();
    total += rows.length;
    nonblank += rows.filter(
      (x) => x.trim() && !/^\s*(\/\/|\/\*|\*)/.test(x),
    ).length;
  }
  return {
    ref,
    files: inputs.length,
    compactBytes,
    total,
    nonblank,
    roster: sha(JSON.stringify(inputs.map((x) => x[1]))),
  };
}

// No credit for moving product code into a new script, dependency or build input.
export function boundaryChanges(ref, base = performanceBase) {
  // Report every changed, uncounted executable or build input. A test suffix
  // is not proof that a module cannot be imported by shipping code.
  return git([
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    "--diff-filter=ACMRT",
    base,
    ref,
  ])
    .toString()
    .split("\0")
    .filter((f) => f && !counted(f));
}
export function sizeDelta(ref) {
  const base = census(baseline),
    next = census(ref);
  if (base.total !== 161183 || base.nonblank !== 145753)
    throw Error("counting rule drift");
  const boundaries = boundaryChanges(ref);
  return {
    base,
    next,
    boundaryCount: boundaries.length,
    boundaryFiles: boundaries,
    boundaries: sha(JSON.stringify(boundaries)),
    remaining: {
      total: Math.max(0, next.total - Math.floor(base.total / 2)),
      compactBytes: Math.max(
        0,
        next.compactBytes - Math.floor(base.compactBytes / 2),
      ),
      nonblank: Math.max(0, next.nonblank - Math.floor(base.nonblank / 2)),
    },
    compactRatio: next.compactBytes / base.compactBytes,
  };
}
