import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerCommandsData } from "../protocol/types.js";
import { CompanionExecutor } from "./companion-executor.js";
import { parseLiveCommand } from "./grammar.js";

// Exercise the direct path without ever launching a process.
const launch = vi.hoisted(() =>
  vi.fn<(file: string, args: string[]) => boolean>(),
);
vi.mock("node:child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    _options: unknown,
    done: (error: Error | null) => void,
  ) => {
    const ok = launch(file, args);
    queueMicrotask(() => done(ok ? null : new Error("Not found")));
    return { kill: vi.fn() };
  },
}));

async function openTarget(target: string, direct: boolean, goal: string) {
  const sent: ComputerCommandsData[] = [];
  const executor = new CompanionExecutor({
    enableHostDirectOpen: direct,
    targetOs: "macos",
    getMode: () => "drive",
    getSessionId: () => "launch",
    clock: () => 1000,
    postOpenFreshMetaTimeoutMs: 0,
    transport: {
      isClientConnected: true,
      sendJson(type, data) {
        if (type === "computer.commands") {
          const batch = data as ComputerCommandsData;
          if (batch.cmds[0]?.verb === "open") sent.push(batch);
          queueMicrotask(() =>
            executor.onCommandResult({
              cmd_id: batch.cmd_id,
              ok: true,
              status: "succeeded",
              code: "ok",
            }),
          );
        }
        return true;
      },
    },
  });
  executor.beginTask();
  try {
    const frame = {
      seq: 1,
      ts: 1000,
      jpeg: new Uint8Array(),
      width: 800,
      height: 600,
      companionSeq: 1,
      frameGen: 1,
    };
    executor.freezeActionBasis(frame, goal);
    const result = await executor.execute(
      parseLiveCommand(`open_url "${target}"`)!,
      frame,
      new AbortController().signal,
    );
    return { result, sent };
  } finally {
    await executor.endTask();
    executor.dispose();
  }
}
describe("macOS filenames and web navigation", () => {
  beforeEach(() => {
    launch.mockReset().mockReturnValue(true);
  });
  it.each([true, false])(
    "does not infer a website from the requested filename (direct %s)",
    async (direct) => {
      for (const goal of [
        'Open the file "BUDGET.csv".',
        "Please open file named 'budget.csv'",
        "Open the budget.csv file",
        "请打开文件“budget.csv”。",
        "打开 budget.csv 文件",
      ]) {
        const { result, sent } = await openTarget("budget.csv", direct, goal);
        expect(result, goal).toMatchObject({
          ok: false,
          error: "invalid_open_url",
        });
        expect(sent).toHaveLength(0);
      }
      expect(launch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Open the site budget.csv", "budget.csv"],
    ['Open the file "budget.csv" or visit budget.csv', "budget.csv"],
    ["Open file budget.csv | Live user updates: use the site", "budget.csv"],
    ["Open file budget.csv", "documents.example.org"],
    ["Open file budget.csv", "budget.csv/files"],
    ["Open file budget.csv", "https://budget.csv/"],
  ])(
    "preserves explicit and independent navigation for %s via %s",
    async (goal, url) => {
      const { result, sent } = await openTarget(url, false, goal);
      expect(result.ok).toBe(true);
      expect(sent).toHaveLength(1);
    },
  );

  it.runIf(process.platform === "darwin")(
    "preserves direct navigation to a bare site",
    async () => {
      const { result } = await openTarget(
        "example.org",
        true,
        "Open the site example.org",
      );
      expect(result.ok).toBe(true);
      expect(launch).toHaveBeenCalledWith("open", ["https://example.org"]);
    },
  );
});
