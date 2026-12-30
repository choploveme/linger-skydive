import { describe, expect, it, vi } from "vitest";
import { TokenBudgetGuard } from "../models/provider-matrix.js";
import { createInMemoryCompanionTransportPair } from "../transport/companion-transport.js";
import { LiveSkydiveHost } from "./host.js";
import { LiveHistory } from "./history.js";
import { LiveLedger } from "./ledger.js";
import { LiveModelClient } from "./model-client.js";
import { SlowGear, TokenBudgetExceededError } from "./slow-gear.js";

const answer = JSON.stringify({
  goal_met: true,
  keep_running: false,
  next_plan: "",
});

type Recovery = "empty_reply" | "gateway_502" | "failover";
function scriptedClient(recovery: Recovery, includeUsage = true) {
  let time = 10_000;
  const clock = () => time;
  const calls: string[] = [];
  const reply = (first: boolean) => {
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
    const end =
      first && recovery === "failover"
        ? '{"error":{"message":"connection reset"}}'
        : "[DONE]";
    return new Response(
      "data: " + JSON.stringify(chunk) + "\n\ndata: " + end + "\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const endpoint = {
    provider: "openai-compatible",
    model: "mock",
    apiKey: "test",
  };
  const model = new LiveModelClient({
    ...endpoint,
    baseUrl: "https://example.invalid/v1",
    clock,
    fetchFn: async () => {
      calls.push("primary");
      if (calls.length === 1 && recovery === "gateway_502")
        return new Response("Bad Gateway", { status: 502 });
      return reply(calls.length === 1);
    },
    fallbacks:
      recovery === "failover"
        ? [
            {
              ...endpoint,
              baseUrl: "https://backup.invalid/v1",
              fetchFn: async () => {
                calls.push("fallback");
                return reply(false);
              },
            },
          ]
        : [],
  });
  return { model, clock, calls };
}

function createFixture(
  taskTokenBudget: number,
  includeUsage = true,
  recovery: Recovery = "empty_reply",
) {
  const { model, clock, calls } = scriptedClient(recovery, includeUsage);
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
    calls,
    requests: () => calls.length,
  };
}

describe("Slow generation settlement", () => {
  it.each([80, 1000])(
    "settles Slow usage through the host and loop adapters with a cap of %i",
    async (cap) => {
      const { model, calls } = scriptedClient("empty_reply");
      const host = new LiveSkydiveHost({
        transport: createInMemoryCompanionTransportPair().hostTransport,
        dbPath: ":memory:",
        enableLocalScreenCaptureFallback: false,
        liveModel: {
          async *streamFast() {
            yield 'escalate "check the selection"\n';
          },
          completeSlow: model.completeSlow.bind(model),
          async prefill() {},
          async detectMaxModelLen() {
            return 8192;
          },
        },
        params: { reflectMode: "always" },
      });
      try {
        await host.start();
        const budget = new TokenBudgetGuard({
          taskTokenBudget: cap,
          dailyTokenBudget: 0,
        });
        host.loop.setTokenBudgetGuard(budget);
        const result = await host.runTurn("Check the selection.", {
          maxTurns: 1,
        });
        expect(calls).toHaveLength(cap === 80 ? 1 : 2);
        expect(result.ok).toBe(cap !== 80);
        if (cap === 80) expect(result.error).toBe("budget_exceeded");
        expect(budget.checkBudget().taskTokensUsed).toBe(cap === 80 ? 80 : 110);
      } finally {
        await host.stop();
      }
    },
  );

  it("settles a gateway error separately from the successful rescue", async () => {
    const f = createFixture(1000, true, "gateway_502");
    expect((await f.run()).decision.taskCompleted).toBe(true);
    expect(f.calls).toEqual(["primary", "primary"]);
    expect(f.diagnostics.slice(0, 2)).toMatchObject([
      { phase: "primary", status: "failed", inputTokens: undefined },
      {
        phase: "gateway_502",
        status: "returned",
        inputTokens: 120,
        outputTokens: 10,
      },
    ]);
    expect(f.budget.checkBudget().taskTokensUsed).toBe(30);
    expect(f.usage).toHaveBeenCalledTimes(1);
    expect(f.calibrate).not.toHaveBeenCalled();
  });

  it.each([80, 1000])(
    "settles partial stream usage before failover with a cap of %i",
    async (cap) => {
      const f = createFixture(cap, true, "failover");
      if (cap === 80) {
        await expect(f.run()).rejects.toBeInstanceOf(TokenBudgetExceededError);
        expect(f.calls).toEqual(["primary"]);
      } else {
        expect((await f.run()).decision.taskCompleted).toBe(true);
        expect(f.calls).toEqual(["primary", "fallback"]);
        expect(f.diagnostics[1]).toMatchObject({
          phase: "primary",
          status: "returned",
          inputTokens: 120,
        });
      }
      expect(f.diagnostics[0]).toMatchObject({
        phase: "primary",
        status: "failed",
        inputTokens: 100,
        outputTokens: 30,
      });
      expect(f.budget.checkBudget().taskTokensUsed).toBe(cap === 80 ? 80 : 110);
      expect(f.usage).toHaveBeenCalledTimes(f.calls.length);
    },
  );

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
