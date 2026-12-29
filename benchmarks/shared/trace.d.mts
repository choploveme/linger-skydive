import type { DesktopPromptProfile } from "./runtime-config.mjs";
import type { LiveSkydiveHost } from "../../packages/core/dist/index.js";

export interface AttemptTrace {
  add(name: string, fields?: Record<string, unknown>): void;
  attach(host: LiveSkydiveHost): void;
  beginTurn(instruction: string, maxSteps: number): void;
  endTurn(result: Awaited<ReturnType<LiveSkydiveHost["runTurn"]>>): void;
  device(batch: {
    readonly cmd_id: string;
    readonly cmds: readonly unknown[];
  }): void;
  finish(outcome: Record<string, unknown>): void;
}
export function createTraceWriter(
  reportPath: string,
  suite: string,
  profile: DesktopPromptProfile & { model: string },
  secrets?: readonly string[],
): {
  readonly file: string;
  start(id: string, attempt?: number): AttemptTrace;
};
