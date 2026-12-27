// Same-model, text-only contention probe. No screen capture or desktop tools.
import {
  buildLiveSystemPrompt,
  firstTaskTurn,
  slowReflectTurn,
} from "../../packages/core/dist/live/prompts.js";
import { voiceIntentFromEnv } from "../../packages/core/dist/voice/jev-intent.js";
import { normalizeLoopbackApiV1BaseUrl } from "../../packages/core/dist/transport/loopback-http.js";
import { cases } from "./cases.mjs";
const env = process.env;
const url = normalizeLoopbackApiV1BaseUrl(env.SKYDIVE_JEV_BASE_URL);
const classify = voiceIntentFromEnv(env);
const input = cases()[2].input;
const system = buildLiveSystemPrompt({
  os: "macos",
  coordinateSpace: "norm1000",
});
async function probe(gear, i, arm) {
  const fixed = {
    ts: 1798342000000 + i * 2000 + (arm === "alone" ? 0 : 1000),
    step: 1,
    maxSteps: 20,
    coordinateSpace: "norm1000",
    surfaceMode: "drive",
  };
  const goal = "查找游戏开始按钮。测试轮次 " + i;
  const user =
    gear === "fast"
      ? firstTaskTurn({ ...fixed, request: goal, source: "voice" })
      : slowReflectTurn({
          ...fixed,
          goal,
          executed: [{ raw: "click 500 500", ok: false, error: "cancelled" }],
          warnings: [],
        });
  const start = performance.now();
  let speech, ttft, cached, tokens;
  if (arm === "together")
    speech = classify(input, AbortSignal.timeout(5000))
      .then((r) => ({
        ms: performance.now() - start,
        reused: r.reusedTokens,
        choice: r.choice,
      }))
      .catch(() => ({ error: true }));
  const response = await fetch(url + "/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + env.SKYDIVE_JEV_API_KEY,
    },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      model: env.SKYDIVE_JEV_MODEL,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: 4,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  let buffer = "";
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const obj = JSON.parse(line.slice(5));
      const d = obj.choices?.[0]?.delta;
      if (d?.content || d?.reasoning_content)
        ttft ??= performance.now() - start;
      if (obj.usage) {
        cached = obj.usage.prompt_tokens_details?.cached_tokens;
        tokens = obj.usage.prompt_tokens;
      }
    }
  }
  if (!ttft) throw Error("No streamed token");
  console.log(
    JSON.stringify({ gear, i, arm, ttft, cached, tokens, jev: await speech }),
  );
}
for (const gear of ["fast", "slow"]) await probe(gear, -1, "warmup");
await classify(input, AbortSignal.timeout(5000));
for (let i = 0; i < Number(env.PAIRS || 16); i++) {
  for (const gear of i % 2 ? ["fast", "slow"] : ["slow", "fast"]) {
    for (const arm of i % 2 ? ["together", "alone"] : ["alone", "together"])
      await probe(gear, i, arm);
  }
}
