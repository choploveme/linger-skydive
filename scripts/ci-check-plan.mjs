import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Normalizes a repository-relative path to POSIX separators without leading
 * `./` or `/`.
 *
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRepoPath(rawPath) {
  return String(rawPath)
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .trim();
}

/**
 * Returns `true` when `rawPath` is documentation or license content that does
 * not affect runtime packages, native helpers, or automated test suites.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
export function isDocsOnlyPath(rawPath) {
  const normalized = normalizeRepoPath(rawPath);
  if (normalized.length === 0 || normalized === "ALL") {
    return false;
  }
  if (normalized === "LICENSE" || normalized.startsWith("docs/")) {
    return true;
  }
  return normalized.toLowerCase().endsWith(".md");
}

/**
 * Splits raw diff output into individual file entries.
 *
 * @param {string} input
 * @param {{ nul?: boolean }} [options]
 * @returns {string[]}
 */
export function parseChangedPaths(input, options = {}) {
  if (input.length === 0) {
    return [];
  }
  const parts = options.nul ? input.split("\0") : input.split(/\r?\n/);
  return parts.filter((entry) => entry.length > 0);
}

/**
 * Computes whether full code CI jobs must run (`code: true`) or can be skipped
 * as a docs-only change (`code: false, docsOnly: true`).
 *
 * Fails closed (`code: true`) whenever the changed file list is empty or
 * includes the `"ALL"` sentinel.
 *
 * @param {readonly string[]} rawPaths
 * @returns {{ code: boolean; docsOnly: boolean; changedCount: number }}
 */
export function computeCiPlan(rawPaths) {
  const files = rawPaths
    .map((entry) => normalizeRepoPath(entry))
    .filter((entry) => entry.length > 0);

  if (files.length === 0) {
    return {
      code: true,
      docsOnly: false,
      changedCount: 0,
    };
  }

  const hasCodeChange = files.some(
    (file) => file === "ALL" || !isDocsOnlyPath(file),
  );

  return {
    code: hasCodeChange,
    docsOnly: !hasCodeChange,
    changedCount: files.length,
  };
}

/**
 * Formats a CI plan for `$GITHUB_OUTPUT`.
 *
 * @param {{ code: boolean; docsOnly: boolean; changedCount: number }} plan
 * @returns {string}
 */
export function formatCiPlanGithubOutput(plan) {
  return [
    `code=${plan.code}`,
    `docs_only=${plan.docsOnly}`,
    `changed_count=${plan.changedCount}`,
    "",
  ].join("\n");
}

/**
 * Parses CLI arguments; throws on unknown flags so CI workflows fail closed.
 *
 * @param {readonly string[]} argv
 * @returns {{ all: boolean; nul: boolean; format: "github" | "json" }}
 */
function parseCliArgs(argv) {
  let all = false;
  let nul = false;
  /** @type {"github" | "json"} */
  let format = "github";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--all") {
      all = true;
    } else if (arg === "-z" || arg === "--nul") {
      nul = true;
    } else if (arg === "--format") {
      const value = argv[i + 1];
      if (value !== "github" && value !== "json") {
        throw new Error(`Invalid --format value: ${String(value)}`);
      }
      format = value;
      i += 1;
    } else if (arg !== undefined && arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length);
      if (value !== "github" && value !== "json") {
        throw new Error(`Invalid --format value: ${value}`);
      }
      format = value;
    } else {
      throw new Error(`Unknown argument: ${String(arg)}`);
    }
  }

  return { all, nul, format };
}

const currentFile = fileURLToPath(import.meta.url);
const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === currentFile;

if (isDirectRun) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    const paths = cli.all
      ? ["ALL"]
      : parseChangedPaths(readFileSync(0, "utf8"), { nul: cli.nul });
    const plan = computeCiPlan(paths);
    if (cli.format === "json") {
      process.stdout.write(`${JSON.stringify(plan)}\n`);
    } else {
      process.stdout.write(formatCiPlanGithubOutput(plan));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`ci-check-plan failed: ${message}`);
    process.exit(1);
  }
}
