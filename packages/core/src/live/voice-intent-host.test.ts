import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryCompanionTransportPair } from "../transport/companion-transport.js";
import type { HostToCompanionMessage } from "../protocol/types.js";
import type {
  IntentScore,
  VoiceIntent,
  VoiceIntentClassifier,
} from "../voice/jev-intent.js";
import { LiveSkydiveHost } from "./host.js";
import { VoiceProgress } from "./voice-progress.js";

const score = (choice: VoiceIntent): IntentScore => ({
  choice,
  confidence: 0.96,
  margin: 0.95,
  reusedTokens: 100,
  promptTokens: 140,
  prefixTokens: 100,
});
let cleanup: LiveSkydiveHost | undefined;
afterEach(async () => {
  await cleanup?.stop();
  cleanup = undefined;
  vi.restoreAllMocks();
});

async function fixture(
  voiceIntent?: VoiceIntentClassifier,
  spokenRepliesEnabled = false,
  pending?: Promise<void>,
  fail = false,
  onStream?: () => void,
) {
  const synthesized: string[] = [];
  const pair = createInMemoryCompanionTransportPair();
  const host = (cleanup = new LiveSkydiveHost({
    transport: pair.hostTransport,
    voiceIntent,
    settings: { mode: "drive", voiceMode: "local-live", spokenRepliesEnabled },
    ttsAdapter: {
      id: "fixture",
      async *synthesizeStream(text) {
        synthesized.push(text);
        yield new Uint8Array(640);
      },
    },
    sttAdapter: {
      id: "fixture",
      async transcribe() {
        throw Error("unexpected STT");
      },
    },
    liveModel: {
      async *streamFast() {
        onStream?.();
        await pending;
        if (fail) throw Error("test stream failed");
        yield 'done "结束"\n';
      },
      async completeSlow() {
        return {
          content:
            '{"task_completed":true,"should_continue":false,"next_action_plan":""}',
          elapsedMs: 1,
        };
      },
      async prefill() {},
      async detectMaxModelLen() {
        return 8192;
      },
    },
    enableHostDirectOpen: false,
    enableLocalScreenCaptureFallback: false,
  }));
  await host.start();
  const client = pair.createCompanionClient();
  const says: Array<{ text: string; speak?: boolean }> = [];
  client.on("message", (msg: HostToCompanionMessage) => {
    if (msg.type === "say") says.push(msg.data);
  });
  client.connect();
  client.sendEnvelope("auth", {
    token: host.authToken,
    protocol_version: 1,
    protocol_minor: 1,
    app_version: "test",
    pid: 1234,
    capabilities: ["protocol.v1.1", "lease.actuator_epoch"],
  });
  client.sendEnvelope("permissions.status", {
    screen_recording: "granted",
    accessibility: "granted",
    microphone: "granted",
    relaunch_required: false,
  });
  const send = (text: string) =>
    client.sendEnvelope("input.text", { source: "voice", text });
  const counters = () => host.getFullDuplexRuntimeSnapshot().voiceTriage;
  return { host, client, send, counters, says, synthesized };
}

describe("voice final intent routing", () => {
  it("honours model corrections and supplements independently of the keyword rules", async () => {
    const classify = vi
      .fn<VoiceIntentClassifier>()
      .mockResolvedValueOnce(score("CORRECT"))
      .mockResolvedValueOnce(score("SUPPLEMENT"));
    const { host, send } = await fixture(classify);
    vi.spyOn(host.loop, "hasActiveTask", "get").mockReturnValue(true);
    const amend = vi.spyOn(host.loop, "amendActiveTask").mockReturnValue(true);
    const note = vi.spyOn(host.loop, "pushLive").mockImplementation(() => {});
    send("右边绿色那个");
    await vi.waitFor(() => expect(amend).toHaveBeenCalledOnce());
    send("记得写上‘不是我的’");
    await vi.waitFor(() => expect(note).toHaveBeenCalledOnce());
    expect(amend).toHaveBeenCalledOnce();
    expect(note.mock.calls[0]?.[0]).toMatchObject({ wakeWait: false });
  });
  it("answers repeated ASK in text without steering, resubmitting or synthesizing speech", async () => {
    vi.spyOn(VoiceProgress.prototype, "answer").mockReturnValue(
      "已点击「日历」。",
    );
    const { host, send, says, counters } = await fixture(async () =>
      score("ASK"),
    );
    vi.spyOn(host.loop, "hasActiveTask", "get").mockReturnValue(true);
    const submit = vi.spyOn(host.loop, "submitTask");
    const note = vi.spyOn(host.loop, "pushLive");
    const amend = vi.spyOn(host.loop, "amendActiveTask");
    send("找到了吗？");
    await vi.waitFor(() => expect(says).toHaveLength(1));
    send("现在呢？");
    await vi.waitFor(() => expect(says).toHaveLength(2));
    expect(says.every((x) => x.text && x.speak === false)).toBe(true);
    expect(counters().progress_query).toBe(2);
    expect(submit).not.toHaveBeenCalled();
    expect(amend).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
  });
  it("keeps an ASK with no evidence silent even when speech is enabled", async () => {
    const { send, says, synthesized, counters } = await fixture(
      async () => score("ASK"),
      true,
    );
    send("现在呢？");
    await vi.waitFor(() => expect(counters().progress_query).toBe(1));
    expect(says).toHaveLength(0);
    expect(synthesized).toHaveLength(0);
  });
  it("does not announce completion or restart a task when ASK has no receipt", async () => {
    const classify = vi
      .fn<VoiceIntentClassifier>()
      .mockResolvedValue(score("ASK"));
    const { host, send, says, counters } = await fixture(classify);
    await host.runTurn("查找日历", { fromSpeech: true });
    await vi.waitFor(() => expect(says).toHaveLength(1));
    const submit = vi.spyOn(host.loop, "submitTask");
    send("查完了吗？");
    await vi.waitFor(() => expect(counters().progress_query).toBe(1));
    expect(classify.mock.calls[0]?.[0]).toMatchObject({
      goal: "查找日历",
      status: "completed",
    });
    expect(says.map((x) => x.text)).toEqual(["结束"]);
    expect(submit).not.toHaveBeenCalled();
  });
  it("honours spoken replies and filters its own echo before classification", async () => {
    const classifier = vi
      .fn<VoiceIntentClassifier>()
      .mockResolvedValue(score("ASK"));
    vi.spyOn(VoiceProgress.prototype, "answer").mockReturnValue(
      "已找到「日历」，点击没有成功。",
    );
    const { send, says, synthesized } = await fixture(classifier, true);
    send("进展如何");
    await vi.waitFor(() => expect(synthesized).toHaveLength(1));
    expect(says[0]?.text).toBe(synthesized[0]);
    send(synthesized[0]!);
    await new Promise((resolve) => setImmediate(resolve));
    expect(classifier).toHaveBeenCalledOnce();
  });
  it("keeps NEW independent while an active task is running", async () => {
    const { host, send } = await fixture(async () => score("NEW"));
    vi.spyOn(host.loop, "hasActiveTask", "get").mockReturnValue(true);
    const submit = vi.spyOn(host.loop, "submitTask");
    send("帮我看汇率");
    await vi.waitFor(() =>
      expect(submit).toHaveBeenCalledWith("帮我看汇率", "voice"),
    );
    expect(submit).toHaveBeenCalledOnce();
  });
  it.each(["absent", "unavailable", "timeout"])(
    "uses main's triage when %s",
    async (kind) => {
      const { host, send, counters } = await fixture(
        kind === "absent"
          ? undefined
          : kind === "unavailable"
            ? async () => {
                throw Error("offline");
              }
            : () => new Promise(() => {}),
      );
      vi.spyOn(host.loop, "hasActiveTask", "get").mockReturnValue(true);
      const note = vi.spyOn(host.loop, "pushLive").mockImplementation(() => {});
      send("找到了吗？");
      await vi.waitFor(() => expect(note).toHaveBeenCalledOnce(), {
        timeout: 1500,
      });
      expect(counters().soft_steer).toBe(1);
      expect(counters().progress_query).toBe(0);
    },
  );
  it.each(["stop", "privacy", "newer final", "disconnect"])(
    "discards a late decision after %s",
    async (reason) => {
      let finish!: (x: IntentScore) => void;
      const classify = vi
        .fn<VoiceIntentClassifier>()
        .mockImplementationOnce(
          () =>
            new Promise((r) => {
              finish = r;
            }),
        )
        .mockResolvedValue(score("IGNORE"));
      const { send, says, client, counters } = await fixture(classify);
      send("现在进度怎么样");
      await vi.waitFor(() => expect(classify).toHaveBeenCalledOnce());
      if (reason === "stop") send("停");
      if (reason === "privacy") {
        client.sendEnvelope("privacy.suppressed", { active: true });
        send("这条不能外发");
      }
      if (reason === "newer final") send("嗯");
      if (reason === "disconnect") client.close();
      await vi.waitFor(() =>
        expect(classify.mock.calls[0]?.[1].aborted).toBe(true),
      );
      finish(score("ASK"));
      await new Promise((resolve) => setImmediate(resolve));
      expect(classify).toHaveBeenCalledTimes(reason === "newer final" ? 2 : 1);
      expect(says).toHaveLength(0);
      expect(counters().progress_query).toBe(0);
    },
  );
  it.each(["NEW", "SUPPLEMENT"] as const)(
    "submits the next goal exactly once after completion (%s)",
    async (intent) => {
      const classify: VoiceIntentClassifier = async () => score(intent);
      const transition = vi
        .fn<NonNullable<VoiceIntentClassifier["transition"]>>()
        .mockResolvedValue({ ...score("NEW"), choice: "AFTER" });
      classify.transition = transition;
      const { host, send } = await fixture(classify);
      await host.runTurn("打开一个应用");
      const submit = vi.spyOn(host.loop, "submitTask");
      send("然后查阅今天的新闻");
      await vi.waitFor(() =>
        expect(submit).toHaveBeenCalledWith("然后查阅今天的新闻", "voice"),
      );
      expect(transition).toHaveBeenCalledTimes(intent === "NEW" ? 0 : 1);
      expect(submit).toHaveBeenCalledOnce();
    },
  );
  it("does not launch an orphan hint or a stale correction when scheduling is unavailable", async () => {
    const classify: VoiceIntentClassifier = async () => score("SUPPLEMENT");
    classify.transition = async () => {
      throw Error("offline");
    };
    const { host, send, says, counters } = await fixture(classify);
    await host.runTurn("打开首页");
    const submit = vi.spyOn(host.loop, "submitTask");
    send("页面角落的小字");
    await vi.waitFor(() => expect(counters().clarify).toBe(1));
    expect(says).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled();
  });
  it.each([
    ["SUPPLEMENT", "NOW", true],
    ["CORRECT", "NOW", true],
    ["NEW", "AFTER", false],
    ["SUPPLEMENT", "CLARIFY", false],
  ] as const)(
    "after a stop, only schedules a fresh actionable final (%s, %s)",
    async (intent, scheduling, start) => {
      let release!: () => void;
      const pending = new Promise<void>((r) => {
        release = r;
      });
      const classify: VoiceIntentClassifier = async () => score(intent);
      const transition = vi
        .fn<NonNullable<VoiceIntentClassifier["transition"]>>()
        .mockResolvedValue({ ...score("NEW"), choice: scheduling });
      classify.transition = transition;
      const { host, send, says, counters } = await fixture(
        classify,
        false,
        pending,
      );
      const original = host.runTurn("打开文件");
      try {
        await vi.waitFor(() => expect(host.loop.hasActiveTask).toBe(true));
        host.stopSession("user_stop");
      } finally {
        release();
      }
      await original;
      const submit = vi.spyOn(host.loop, "submitTask");
      send("重新打开当前文件");
      await vi.waitFor(() =>
        expect(counters()[start ? "new_task" : "clarify"]).toBe(1),
      );
      expect(transition.mock.calls[0]?.[0]).toMatchObject({
        status: "stopped",
        task_ended: true,
      });
      if (start) {
        await vi.waitFor(() =>
          expect(submit).toHaveBeenCalledWith("重新打开当前文件", "voice"),
        );
        expect(submit).toHaveBeenCalledOnce();
      } else {
        expect(submit).not.toHaveBeenCalled();
        expect(says).toHaveLength(0);
      }
    },
  );
  it.each(["complete", "stop", "privacy", "correct", "fail", "joint"] as const)(
    "schedules dependent work only after successful completion (%s)",
    async (action) => {
      let release!: () => void;
      const pending = new Promise<void>((r) => {
        release = r;
      });
      const classify = vi
        .fn<VoiceIntentClassifier>()
        .mockResolvedValueOnce(
          action === "joint"
            ? { ...score("NEW"), transition: "AFTER" }
            : score("NEW"),
        )
        .mockResolvedValueOnce(score("CORRECT"));
      const classifier: VoiceIntentClassifier = classify;
      const transition = vi
        .fn<NonNullable<VoiceIntentClassifier["transition"]>>()
        .mockResolvedValue({ ...score("NEW"), choice: "AFTER" });
      classifier.transition = transition;
      const { host, send, counters, client, says } = await fixture(
        classifier,
        false,
        pending,
        action === "fail",
      );
      const submit = vi.spyOn(host.loop, "submitTask");
      const original = host.runTurn("找到一份报告");
      try {
        await vi.waitFor(() => expect(host.loop.hasActiveTask).toBe(true));
        send("接着把它转成 PDF");
        await vi.waitFor(() => expect(counters().queue_task).toBe(1));
        expect(says).toHaveLength(0);
        expect(submit).toHaveBeenCalledTimes(1);
        expect(host.loop.activeGoalAmendments).toHaveLength(0);
        if (action === "privacy")
          client.sendEnvelope("privacy.suppressed", { active: true });
        if (action === "stop") host.stopSession("user_stop");
        if (action === "correct") {
          send("换一个文件");
          await vi.waitFor(() => expect(counters().hard_steer).toBe(1));
        }
        await new Promise((r) => setImmediate(r));
      } finally {
        release();
      }
      const result = await original;
      expect(transition).toHaveBeenCalledTimes(action === "joint" ? 0 : 1);
      if (action === "complete" || action === "joint") {
        expect(result.ok).toBe(true);
        await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
        expect(submit).toHaveBeenLastCalledWith("接着把它转成 PDF", "voice");
      } else {
        await new Promise((r) => setImmediate(r));
        expect(submit).toHaveBeenCalledTimes(1);
        expect(says).toHaveLength(0);
      }
    },
  );
  it("reconciles a task finishing during the transition decision", async () => {
    let release!: () => void;
    let decide!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const decision = new Promise<void>((r) => {
      decide = r;
    });
    const classify: VoiceIntentClassifier = async () => score("NEW");
    const secondary = vi.fn<NonNullable<VoiceIntentClassifier["transition"]>>(
      async () => {
        await decision;
        return { ...score("NEW"), choice: "AFTER" as const };
      },
    );
    classify.transition = secondary;
    let started!: () => void;
    const streaming = new Promise<void>((r) => {
      started = r;
    });
    const { host, send } = await fixture(
      classify,
      false,
      pending,
      false,
      started,
    );
    const original = host.runTurn("打开编辑器");
    await streaming;
    const submit = vi.spyOn(host.loop, "submitTask");
    send("写一份周报");
    await vi.waitFor(() => expect(secondary).toHaveBeenCalledOnce());
    release();
    await original;
    decide();
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenCalledWith("写一份周报", "voice");
  });
});
