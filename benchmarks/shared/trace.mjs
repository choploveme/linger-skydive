// Opt-in only. One private sidecar per suite invocation, one line per attempt.
// Buffer in memory: no filesystem I/O in the timed model or device callbacks.
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";

const MAX_EVENTS = 2048;
const MAX_TEXT = 4096;

function sanitize(value, secrets) {
  if (typeof value !== "string") return value;
  let text = value;
  for (const secret of secrets) {
    text = text.replaceAll(secret, "[redacted]");
  }
  // Never persist inline thought blocks, typed payloads, data URLs or auth headers.
  if (/<\/?(?:think|thinking|analysis|reasoning)\b/i.test(text))
    return "[omitted]";
  if (/\b(?:run_shell|run_code|run_bash)\b/i.test(text))
    return "[tool omitted]";
  if (
    /["'](?:action|verb|type)["']\s*:\s*["'](?:type|paste|write|insert_text)["']/i.test(
      text,
    )
  )
    return "[text action omitted]";
  text = text
    .replace(
      /(?:data:[^\s,]*;base64,|[A-Za-z0-9+/]{256})[A-Za-z0-9+/=]*/gi,
      "[binary]",
    )
    .replace(/\b(?:bearer\s+|sk-)[^\s"']+/gi, "[redacted]")
    .replace(
      /\b(?:authorization|password|api[_-]?key|access[_-]?token|secret|cookie)\b["']?\s*[:=]\s*.+/gi,
      "[redacted]",
    )
    .replace(/\bhttps?:\/\/[^\s"']+/gi, "[url]")
    .replace(/[^\s@"']{1,128}@[^\s@"']{1,255}\.[^\s@"']+/g, "[email]")
    // Unquoted payloads belong to command lines. In prose, "Paste button"
    // and "file type dropdown" are ordinary UI labels.
    .replace(
      /^([ \t]*(?:(?:[-*+•]|\d+[.)])[ \t]*)?(?:type|paste|write|insert_text))[ \t]+.+/gim,
      "$1 [redacted]",
    )
    // Keep closing quotes on UI labels and spaced shortcut hints such as
    // "Paste (Ctrl+V)". Inline commands use type "text" or write("text").
    .replace(
      /\b(type|paste|write|insert_text)(?:[ \t]+["'“‘]|\().*/gi,
      "$1 [redacted]",
    );
  return text.length > MAX_TEXT
    ? text.slice(0, MAX_TEXT) + "…[truncated]"
    : text;
}

export function createTraceWriter(reportPath, suite, profile, secrets = []) {
  if (!reportPath) throw new Error("--trace requires a JSON report path");
  // Local gateways often use a single digit or letter as a placeholder key.
  // Keep header-based redaction active for credentials of any length.
  const secretValues = secrets
    .map((secret) => secret?.trim())
    .filter((secret) => secret?.length >= 4);
  const base = path.resolve(reportPath);
  mkdirSync(path.dirname(base), { recursive: true });
  const file = path.join(mkdtempSync(base + ".trace-"), "attempts.jsonl");
  console.error("[trace] " + file);
  return {
    file,
    start(id, attempt = 1) {
      const start = performance.now();
      const events = [];
      let dropped = 0;
      let closed = false;
      let step;
      let turn = 0;
      const detach = [];
      const add = (event, fields = {}) => {
        if (closed) return;
        if (events.length >= MAX_EVENTS) {
          dropped++;
          return;
        }
        if (event === "fast.input") step = fields.step;
        events.push({
          event,
          ms: Math.round((performance.now() - start) * 100) / 100,
          turn,
          step,
          ...fields,
        });
      };
      return {
        add,
        attach(host) {
          const loop = host.loop;
          if (typeof loop.onDiagnostic !== "function") {
            throw new Error(
              "--trace needs a core build with onDiagnostic. Run pnpm build.",
            );
          }
          detach.push(loop.onDiagnostic(add));
          detach.push(
            loop.on((e) => {
              const { type, taskId } = e;
              switch (type) {
                case "task.started":
                  add(type, { taskId, kind: e.kind });
                  break;
                case "command.dispatched":
                case "command.deferred":
                  add(type, {
                    taskId,
                    step: e.step ?? step,
                    command: e.command.raw,
                    kind: e.command.kind,
                    reason: e.reason,
                  });
                  break;
                case "parse_error":
                  add(type, {
                    taskId,
                    raw: e.error.raw,
                    reason: e.error.reason,
                  });
                  break;
                case "command.result": {
                  const {
                    command,
                    ok,
                    error,
                    preempted,
                    notDispatched,
                    landing,
                    verdict,
                  } = e.result;
                  add(type, {
                    taskId,
                    command: command.raw,
                    ok,
                    error,
                    preempted,
                    notDispatched,
                    landing,
                    rule: verdict?.rule,
                    verdict: verdict?.outcome,
                  });
                  break;
                }
                case "slow_decision": {
                  const {
                    taskCompleted,
                    shouldContinue,
                    nextActionPlan,
                    userReply,
                    stuck,
                    progressMade,
                  } = e.decision;
                  add(type, {
                    taskId,
                    step: e.step,
                    elapsedMs: e.elapsedMs,
                    taskCompleted,
                    shouldContinue,
                    nextActionPlan,
                    userReply,
                    stuck,
                    progressMade,
                  });
                  break;
                }
                case "task.completed":
                  add(type, {
                    taskId,
                    status: e.status,
                    reason: e.reason,
                    steps: e.steps,
                    stuckSignal: e.stuckSignal,
                    hadGuiAttempt: e.hadGuiAttempt,
                  });
                  break;
              }
            }),
          );
        },
        beginTurn(instruction, maxSteps) {
          turn++;
          step = undefined;
          add("turn.input", { instruction, maxSteps });
        },
        endTurn(result) {
          const { ok, status, doneSummary, error, errorCode, cancelledReason } =
            result;
          add("turn.result", {
            ok,
            status,
            doneSummary,
            error,
            errorCode,
            cancelledReason,
            steps: result.telemetry?.turnsUsed,
            validationRetries: result.telemetry?.validationRetryCount,
            emptyActions: result.telemetry?.emptyActionCount,
            parseErrors: result.parseErrors?.length,
            records: result.records?.map((r) => ({
              verb: r.command?.verb,
              executed: r.executed,
              rule: r.verdict?.rule,
              outcome: r.verdict?.outcome,
            })),
          });
        },
        device(batch) {
          const commands = (batch?.cmds ?? []).map((c) => ({
            verb: c.verb,
            args: c.args?.map((a) =>
              typeof a === "number" ||
              /^(?:left|right|middle|mouse|all)$/.test(a)
                ? a
                : "[text]",
            ),
            point: c.target && [c.target.x, c.target.y],
            end: c.end_target && [c.end_target.x, c.end_target.y],
          }));
          const cleanup =
            commands.length === 1 &&
            commands[0].verb === "release" &&
            commands[0].args?.[0] === "all";
          add("device.received", { cmdId: batch?.cmd_id, commands, cleanup });
        },
        finish(outcome) {
          if (closed) return;
          closed = true;
          for (const off of detach) off();
          const record = {
            version: 1,
            suite,
            id,
            attempt,
            profile,
            events,
            dropped,
            outcome,
          };
          try {
            appendFileSync(
              file,
              JSON.stringify(record, (_key, value) =>
                sanitize(value, secretValues),
              ) + "\n",
              { mode: 0o600 },
            );
          } catch {
            console.error(
              "[trace] Failed to append an attempt. Trace is incomplete:",
              file,
            );
          }
        },
      };
    },
  };
}
