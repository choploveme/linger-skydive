import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  computeCiPlan,
  formatCiPlanGithubOutput,
  isDocsOnlyPath,
  normalizeRepoPath,
  parseChangedPaths,
} from "../scripts/ci-check-plan.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const scriptPath = path.join(repoRoot, "scripts", "ci-check-plan.mjs");

describe("ci-check-plan path classifier for required status checks", () => {
  it("normalizes leading ./, leading /, and Windows path separators", () => {
    expect(normalizeRepoPath("./docs\\specs\\live-runtime.md")).toBe(
      "docs/specs/live-runtime.md",
    );
    expect(normalizeRepoPath("/README.md")).toBe("README.md");
  });

  it("identifies markdown, docs/** assets, and LICENSE as docs-only paths", () => {
    for (const docPath of [
      "README.md",
      "LICENSE",
      "docs/codex-adapter.md",
      "docs/assets/benchmark-frontier.png",
      "docs/架构 说明.md",
      "benchmarks/README.md",
      "skills/linger-skydive-computer-use/SKILL.md",
    ]) {
      expect(isDocsOnlyPath(docPath)).toBe(true);
    }

    for (const codePath of [
      "",
      "ALL",
      "package.json",
      ".github/workflows/ci.yml",
      "scripts/check-brand.mjs",
      "packages/core/src/index.ts",
      "native/windows/Cargo.toml",
      "native/macos/Package.swift",
    ]) {
      expect(isDocsOnlyPath(codePath)).toBe(false);
    }
  });

  it("skips code jobs only when changed paths are non-empty and purely docs/license", () => {
    expect(
      computeCiPlan([
        "README.md",
        "docs/specs/observation-streams.md",
        "docs/assets/linger-skydive-icon.png",
        "LICENSE",
      ]),
    ).toEqual({
      code: false,
      docsOnly: true,
      changedCount: 4,
    });

    expect(
      computeCiPlan(["README.md", "packages/core/src/live/loop.ts"]),
    ).toEqual({
      code: true,
      docsOnly: false,
      changedCount: 2,
    });
  });

  it("fails closed (code: true) on empty diffs or ALL sentinel", () => {
    expect(computeCiPlan([])).toEqual({
      code: true,
      docsOnly: false,
      changedCount: 0,
    });
    expect(computeCiPlan(["", "   "])).toEqual({
      code: true,
      docsOnly: false,
      changedCount: 0,
    });
    expect(computeCiPlan(["ALL"])).toEqual({
      code: true,
      docsOnly: false,
      changedCount: 1,
    });
  });

  it("parses NUL-delimited paths preserving spaces and CJK characters", () => {
    const raw = "README.md\0docs/架构 说明.md\0LICENSE\0";
    const parsed = parseChangedPaths(raw, { nul: true });
    expect(parsed).toEqual(["README.md", "docs/架构 说明.md", "LICENSE"]);
    expect(formatCiPlanGithubOutput(computeCiPlan(parsed))).toBe(
      "code=false\ndocs_only=true\nchanged_count=3\n",
    );
  });

  it("supports CLI -z, --all, and fails closed on unknown CLI flags", () => {
    const docsStdout = execFileSync(
      process.execPath,
      [scriptPath, "-z", "--format", "github"],
      {
        input: "README.md\0docs/macos-acceptance.md\0",
        encoding: "utf8",
      },
    );
    expect(docsStdout).toBe("code=false\ndocs_only=true\nchanged_count=2\n");

    const codeStdout = execFileSync(
      process.execPath,
      [scriptPath, "-z", "--format=github"],
      {
        input: "README.md\0.github/workflows/ci.yml\0",
        encoding: "utf8",
      },
    );
    expect(codeStdout).toBe("code=true\ndocs_only=false\nchanged_count=2\n");

    const allJson = execFileSync(
      process.execPath,
      [scriptPath, "--all", "--format=json"],
      {
        encoding: "utf8",
      },
    );
    expect(JSON.parse(allJson)).toEqual({
      code: true,
      docsOnly: false,
      changedCount: 1,
    });

    let exitCode = 0;
    try {
      execFileSync(process.execPath, [scriptPath, "--bogus-flag"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? -1;
    }
    expect(exitCode).toBe(1);
  });
});
