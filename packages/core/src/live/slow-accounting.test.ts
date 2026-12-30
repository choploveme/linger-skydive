import { describe, expect, it, vi } from "vitest";
import { TokenBudgetGuard } from "../models/provider-matrix.js";
import { LiveHistory } from "./history.js";
import { LiveLedger } from "./ledger.js";
import { LiveModelClient } from "./model-client.js";
import { SlowGear, TokenBudgetExceededError } from "./slow-gear.js";

const answer = JSON.stringify({
  goal_met: true,
  keep_running: false,
  next_plan: "",
});

function createFixture(taskTokenBudget: number, includeUsage = true) {
  let time = 10_000;
  const clock = () => time;
  const ledger = new LiveLedger({ systemPrompt: "test", clock });
  const history = new LiveHistory({ dbPath: ":memory:", clock });
  const calibrate = vi.spyOn(ledger, "recordPromptCalibration");
  const budget = new TokenBudgetGuard({
    taskTokenBudget,
    dailyTokenBudget: 0,
    nowMs: clock,
  });
  const diagnostics: Readonly<Record<string, unknown>>[] = [];
  const usage = vi.fn();
  let requests = 0;
  const model = new LiveModelClient({
    provider: "openai-compatible",
    model: "mock",
    baseUrl: "https://example.invalid/v1",
    apiKey: "test",
    clock,
    fetchFn: async () => {
      const first = ++requests === 1;
      time += first ? 400 : 70;
      const chunk = {
        choices: [
          {
            delta: first
              ? { reasoning_content: "sensitive fragment" }
              : { content: answer },
            finish_reason: first ? "length" : "sensitive provider message",
          },
        ],
        usage: first
          ? { prompt_tokens: 100, completion_tokens: 30, cached_tokens: 50 }
          : includeUsage
            ? { prompt_tokens: 120, completion_tokens: 10, cached_tokens: 100 }
            : undefined,
      };
      return new Response(
        "data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const gear = new SlowGear({
    model,
    history,
    ledger,
    clock,
    tokenBudgetGuard: budget,
    metrics: { increment() {}, recordUsage: usage },
  });
  const run = () =>
    gear
      .reflect({
        goal: "inspect",
        step: 1,
        maxSteps: 3,
        executed: [],
        warnings: [],
        signal: new AbortController().signal,
        onDiagnostic: (name, fields) => diagnostics.push({ name, ...fields }),
      })
      .finally(() => history.close());
  return {
    run,
    model,
    usage,
    budget,
    diagnostics,
    calibrate,
    requests: () => requests,
  };
}

describe("Slow generation settlement", () => {
  it("accounts for both generations and calibrates only against the sent ledger", async () => {
    const f = createFixture(1_000);
    expect((await f.run()).decision.taskCompleted).toBe(true);
    expect(f.model.lastTtftMs).toBe(470);
    expect(f.usage).toHaveBeenCalledTimes(2);
    expect(f.budget.checkBudget()).toMatchObject({
      taskTokensUsed: 110,
      dailyTokensUsed: 110,
    });
    expect(f.calibrate).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      expect.any(Number),
      100,
    );
    expect(f.diagnostics).toMatchObject([
      {
        name: "slow.generation",
        phase: "primary",
        elapsedMs: 400,
        finish: "length",
        inputTokens: 100,
        outputTokens: 30,
        cachedTokens: 50,
      },
      {
        name: "slow.generation",
        phase: "empty_reply",
        elapsedMs: 70,
        ttftMs: 70,
        finish: "other",
        inputTokens: 120,
        outputTokens: 10,
        cachedTokens: 100,
      },
      { name: "slow.parse", rescue: false, valid: true },
    ]);
    expect(JSON.stringify(f.diagnostics)).not.toContain("sensitive");
  });
  it("does not reuse a previous usage receipt when the recovery omits it", async () => {
    const f = createFixture(1_000, false);
    await f.run();
    expect(f.requests()).toBe(2);
    expect(f.usage).toHaveBeenCalledTimes(1);
    expect(f.diagnostics[1]?.outputTokens).toBeUndefined();
    expect(f.budget.checkBudget().taskTokensUsed).toBe(80);
  });
  it.each([
    [80, 1, 80],
    [100, 2, 110],
  ])(
    "enforces a %i token cap before further work",
    async (cap, calls, spent) => {
      const f = createFixture(cap);
      await expect(f.run()).rejects.toBeInstanceOf(TokenBudgetExceededError);
      expect(f.requests()).toBe(calls);
      expect(f.budget.checkBudget().taskTokensUsed).toBe(spent);
      expect(f.diagnostics.some((d) => d.name === "slow.parse")).toBe(false);
    },
  );
});
