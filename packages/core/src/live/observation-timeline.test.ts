import { describe, expect, it } from "vitest";
import type { AxElementsData, MediaFrameMetaData } from "../protocol/types.js";
import { LiveFrameStore } from "./frames.js";
import { LiveLoop } from "./loop.js";
import { ObservationStore } from "./observation-store.js";
import type { LiveActionResult, LiveFrame } from "./types.js";

function scene() {
  let wall = 1_800_000_000_000;
  let host = 10;
  const timeline = new ObservationStore(
    () => wall,
    () => host,
  );
  const frames = new LiveFrameStore({ clock: () => wall });
  function capture(
    seq: number,
    native: number | undefined,
    shade = 10,
    pid = 42,
    marker?: [number, number],
  ) {
    const grid = Buffer.alloc(64 * 36, shade);
    if (marker) grid[18 * 64 + 32] = 255;
    const meta: MediaFrameMetaData = {
      seq,
      frame_gen: 1,
      display_id: 1,
      width: 320,
      height: 180,
      scale: 1,
      active_display_rect: [0, 0, 320, 180],
      displays: [],
      cursor: { x: 0, y: 0 },
      capture_pid: pid,
      last_pointer_marker: marker,
      capture_bundle_id: "app",
      capture_monotonic_ms: native,
      luma_grid_64x36_b64: grid.toString("base64"),
    };
    const f = frames.ingestCompanionFrame(
      meta,
      Uint8Array.of(255, 216, shade, 255, 217),
    ).frame;
    timeline.record(f, meta);
    return f;
  }
  function scan(
    frame: LiveFrame,
    id: number,
    start: number,
    dialog: boolean,
    truncated = false,
  ) {
    const data: AxElementsData = {
      frame_seq: frame.companionSeq,
      target_pid: 42,
      target_bundle_id: "app",
      table_id: String(id),
      truncated,
      selected_text: "private",
      scan: {
        id,
        generation: 1,
        revision: id,
        started_ms: start,
        finished_ms: start + 10,
      },
      elements: dialog
        ? [
            {
              n: 1,
              role: "AXDialog",
              name: "private",
              value: "private",
              actions: [],
              bounds: [0, 0, 50, 50],
            },
          ]
        : [],
    };
    expect(timeline.recordAx(data)).toBe(true);
  }
  return {
    timeline,
    frames,
    capture,
    scan,
    tick(ms: number, wallDelta = ms) {
      host += ms;
      wall += wallDelta;
    },
    clock: () => wall,
  };
}
const receipt: LiveActionResult = {
  command: {
    kind: "gui",
    verb: "click",
    args: { x: 1, y: 2 },
    raw: "click 1 2",
  },
  ok: true,
  startedAt: 1_800_000_000_000,
  finishedAt: 1_800_000_000_030,
  completedMonotonicMs: 200,
};

describe("action-relative observations", () => {
  it("separates model input, dispatch and receipt even if a newer capture beats the receipt", () => {
    const { timeline: t, capture, scan, tick } = scene();
    const seen = capture(1, 100);
    const inputId = t.recordModelInput(seen, "fast");
    const input = t.lastModelObservation()!;
    tick(20, -30000);
    const before = capture(2, 140, 20);
    scan(before, 1, 150, true);
    const id = t.beginAction(seen, inputId)!;
    expect(t.lastAction()).toMatchObject({
      id,
      dispatchedAtMs: 30,
      modelInputId: input.id,
    });
    expect(input.point.companionSeq).toBe(1);
    expect(t.beforeAction(id)?.companionSeq).toBe(2);
    tick(15);
    const stale = capture(3, 180, 30);
    tick(5);
    const after = capture(4, 220, 220);
    scan(after, 2, 225, false);
    expect(t.afterAction(id)).toBeUndefined();
    tick(10);
    t.finishAction(id, receipt);
    expect(t.afterAction(id, stale)).toBeUndefined();
    expect(t.afterAction(id)).toMatchObject({
      nativeCaptureMs: 220,
      receivedAtMs: 50,
    });
    expect(t.lastAction()?.receipt).toMatchObject({
      completedMonotonicMs: 200,
      receivedAtMs: 60,
    });
    expect(t.beforeAction(id)?.ax?.facts).toEqual(["dialog open"]);
    expect(t.afterAction(id)?.ax?.facts).toEqual([]);
    expect(JSON.stringify(t.beforeAction(id))).not.toContain("private");
    tick(1501, -1000);
    expect(t.afterAction(id)).toBeUndefined();
    expect(t.afterAction(id, capture(5, 1800))).toBeUndefined();
  });

  it("ties the input id to the admitted basis and ignores a stale id on a different basis", () => {
    const { timeline: t, capture } = scene();
    const seen = capture(1, 100);
    const fast = t.recordModelInput(seen, "fast");
    const next = capture(2, 130, 200);
    const id = t.beginAction(next, fast)!;
    expect(t.lastAction()?.modelInputId).toBeUndefined();
    t.finishAction(id, receipt);
    t.recordModelInput(capture(3, 215, 200), "slow");
    expect(t.beforeAction(id)?.companionSeq).toBe(2);
    expect(t.afterAction(id)?.companionSeq).toBe(3);
    t.resetTask();
    expect(t.lastModelObservation()).toBeUndefined();
    expect(t.lastAction()).toBeUndefined();
  });

  it("requires native ordering or a settled sequence, and honors both when present", () => {
    const { timeline: t, capture } = scene();
    const before = capture(1, 100);
    const id = t.beginAction(before)!;
    t.finishAction(id, { ...receipt, settledFrameSeq: 3 });
    expect(t.afterAction(id, capture(2, 210))).toBeUndefined();
    const next = capture(3, 220);
    expect(t.afterAction(id)?.companionSeq).toBe(3);
    const legacy = t.beginAction(next)!;
    t.finishAction(legacy, { ...receipt, completedMonotonicMs: undefined });
    const noTime = capture(4, undefined);
    expect(t.afterAction(legacy)).toBeUndefined();
    t.resetTask();
    const settled = t.beginAction(noTime)!;
    t.finishAction(settled, {
      ...receipt,
      completedMonotonicMs: undefined,
      settledFrameSeq: 5,
    });
    capture(5, undefined);
    expect(t.afterAction(settled)?.companionSeq).toBe(5);
  });

  it("rejects a late capture even when the companion sequence meets the settled floor", () => {
    const { timeline: t, capture } = scene();
    const id = t.beginAction(capture(1, 100))!;
    t.finishAction(id, { ...receipt, settledFrameSeq: 2 });
    expect(t.afterAction(id, capture(2, 180))).toBeUndefined();
    expect(t.afterAction(id, capture(3, 201))?.companionSeq).toBe(3);
  });

  it("keeps the same-picture AX transition, without using a scan across the action or a truncated scan", () => {
    const { timeline: t, capture, scan } = scene();
    const first = capture(1, 100);
    scan(first, 1, 105, false);
    const id = t.beginAction(first)!;
    t.finishAction(id, receipt);
    const second = capture(2, 210);
    expect(second.seq).toBe(first.seq);
    scan(first, 2, 195, true);
    expect(t.afterAction(id)?.ax).toBeUndefined();
    expect(t.hint(second, 0)).toBeUndefined();
    scan(second, 3, 215, true, true);
    expect(t.afterAction(id)?.ax).toBeUndefined();
    scan(second, 4, 230, true);
    expect(t.hint(second, receipt.finishedAt)).toContain("dialog open");
    expect(t.afterAction(id)?.ax?.facts).toEqual(["dialog open"]);
    expect(t.beforeAction(id)?.ax?.facts).toEqual([]);
    expect(JSON.stringify(t.afterAction(id))).not.toContain("private");
  });

  it("does not attribute the cumulative effect of two commands to the second", () => {
    const { timeline: t, capture } = scene();
    const f = capture(1, 100);
    const inputId = t.recordModelInput(f, "fast");
    t.finishAction(t.beginAction(f, inputId), receipt);
    const late = capture(2, 170, 70);
    const second = t.beginAction(f, inputId)!;
    t.finishAction(second, { ...receipt, completedMonotonicMs: 240 });
    const combined = capture(3, 250, 100);
    expect(t.beforeAction(second)).toBeUndefined();
    expect(t.afterAction(second, late)).toBeUndefined();
    expect(t.afterAction(second, combined)).toBeUndefined();
    const third = t.beginAction(combined)!;
    expect(t.lastAction()?.modelInputId).toBeUndefined();
    expect(t.beforeAction(third)?.companionSeq).toBe(3);
    t.finishAction(third, { ...receipt, completedMonotonicMs: 290 });
    expect(t.afterAction(third, capture(4, 300, 170))?.companionSeq).toBe(4);
  });

  it("does not inherit capture time or pointer coordinates when reusing pixels", async () => {
    const { frames, capture } = scene();
    const marked = capture(1, 210, 11, 42, [160, 90]);
    expect(marked.pointerMarker).toEqual([160, 90]);
    const repeat = capture(2, undefined, 11);
    expect(repeat.seq).toBe(marked.seq);
    expect(repeat.pointerMarker).toBeUndefined();
    expect(repeat.captureMonotonicMs).toBeUndefined();
    expect((await frames.waitFresh(200, 1)).fresh).toBe(false);
  });

  it("omits a baseline AX scan that straddles native completion", () => {
    const { timeline: t, capture, scan } = scene();
    const first = capture(1, 100);
    scan(first, 1, 195, true);
    const id = t.beginAction(first)!;
    t.finishAction(id, receipt);
    const next = capture(2, 220, 230);
    scan(next, 2, 225, false);
    expect(t.beforeAction(id)?.ax).toBeUndefined();
    expect(t.afterAction(id)?.ax?.scan.id).toBe(2);
  });

  it("rejects a failed or late action, scope changes, eviction and task carry-over", () => {
    const { timeline: t, capture } = scene();
    const f = capture(1, 100);
    t.finishAction(t.beginAction(f), { ...receipt, ok: false });
    expect(t.lastAction()).toBeUndefined();
    const old = t.beginAction(f)!;
    const newer = t.beginAction(f)!;
    t.finishAction(old, receipt);
    t.finishAction(newer, { ...receipt, preempted: true });
    expect(t.lastAction()).toBeUndefined();
    const id = t.beginAction(f)!;
    capture(2, 250, 70, 73);
    t.finishAction(id, receipt);
    expect(t.lastAction()).toBeUndefined();
    const third = capture(3, 300);
    const current = t.beginAction(third)!;
    t.finishAction(current, { ...receipt, completedMonotonicMs: 310 });
    for (let i = 4; i <= 20; i++) capture(i, i * 100);
    expect(t.beforeAction(current)).toBeUndefined();
    expect(t.afterAction(current)).toBeUndefined();
    t.resetTask();
    expect(t.lastAction()).toBeUndefined();
    expect(t.latest()?.companionSeq).toBe(20);
    t.clear();
    expect(t.latest()).toBeUndefined();
  });

  it("records Fast and review inputs without adding action-diff prompts", async () => {
    const { timeline: t, capture, tick, scan, clock } = scene();
    let current = capture(1, 100);
    scan(current, 1, 105, true);
    let modelInputId: number | undefined;
    const fast: string[] = [];
    const slow: string[] = [];
    const loop = new LiveLoop({
      observations: t,
      clock,
      params: { postActionSettleMs: 0 },
      frames: {
        latest: () => current,
        capture: async () => current,
        waitFresh: async () => ({ frame: current, fresh: true }),
      },
      executor: {
        beginTask() {},
        endTask: async () => {},
        releaseAll: async () => {},
        async execute(command) {
          tick(35);
          capture(3, 180, 40); // arrives during execution, before completion
          current = capture(4, 220, 190);
          scan(current, 2, 225, false);
          return { ...receipt, command, settledFrameSeq: 4 };
        },
      },
      model: {
        async *streamFast(messages) {
          fast.push(JSON.stringify(messages.at(-1)));
          if (fast.length === 1) {
            const input = t.lastModelObservation();
            expect(input?.point.companionSeq).toBe(1);
            modelInputId = input?.id;
            current = capture(2, 140); // the same pixels, observed during generation
          }
          yield fast.length === 1 ? "click 100 100\n" : 'done "ok"\n';
        },
        async completeSlow(messages) {
          slow.push(JSON.stringify(messages.at(-1)));
          return {
            content:
              '{"goal_met":true,"keep_running":false,"next_plan":"","user_reply":""}',
            elapsedMs: 2,
          };
        },
        prefill: async () => {},
        detectMaxModelLen: async () => undefined,
      },
    });
    try {
      await loop.submitTask("Close this dialog");
      expect(fast[0]).not.toContain("Since the last GUI action");
      for (const prompt of [fast[1], slow[0]]) {
        expect(prompt).not.toContain("Since the last GUI action");
        expect(prompt).not.toContain("changed grid cells");
        expect(prompt).not.toContain("private");
      }
      const action = t.lastAction()!;
      expect(modelInputId).toBeDefined();
      expect(action.modelInputId).toBe(modelInputId);
      expect(t.beforeAction(action.id)?.companionSeq).toBe(2);
      expect(t.afterAction(action.id)?.companionSeq).toBe(4);
      expect(t.lastModelObservation()).toMatchObject({
        gear: "slow",
        point: { companionSeq: 4 },
      });
    } finally {
      await loop.close();
    }
  });
});

describe("resuming the live loop", () => {
  it("keeps only the capture cursor when a review starts on an expired image", () => {
    const { timeline, capture, tick } = scene();
    const start = capture(1, 100);
    tick(1501);
    expect(timeline.recordModelInput(start, "slow")).toBeUndefined();
    expect(timeline.latestAfterReview()).toBeUndefined();
    const newer = capture(2, 200);
    expect(timeline.latestAfterReview()).toBe(newer);
    timeline.resetTask();
    expect(timeline.latestAfterReview()).toBeUndefined();
  });

  it.each([
    "small change",
    "evicted sample",
    "new target",
    "expired",
    "same pixels",
  ] as const)(
    "rechecks the admitted image after review (%s)",
    async (scenario) => {
      const { timeline, frames, capture, tick, clock } = scene();
      capture(1, 100);
      const inputs: Array<number | undefined> = [];
      const messages: string[] = [];
      let reviews = 0;
      const loop = new LiveLoop({
        observations: timeline,
        frames,
        clock,
        diffRatio: () => (scenario === "evicted sample" ? 1 : 0),
        executor: {
          beginTask() {},
          endTask: async () => {},
          releaseAll: async () => {},
          execute: async (command) => ({ ...receipt, command }),
        },
        model: {
          async *streamFast(prompt) {
            messages.push(JSON.stringify(prompt.at(-1)));
            inputs.push(timeline.lastModelObservation()?.point.companionSeq);
            yield 'done "checked"\n';
          },
          async completeSlow() {
            if (++reviews === 1) {
              tick(2000);
              const changed = capture(
                2,
                200,
                scenario === "same pixels" ? 10 : 120,
                scenario === "new target" ? 43 : 42,
              );
              if (scenario === "evicted sample") {
                loop.pushLive({ frame: changed });
                for (let n = 3; n <= 22; n++)
                  capture(n, 100 + n * 100, 120 + n);
              }
              if (scenario === "expired") tick(1501);
              return {
                content:
                  '{"goal_met":false,"keep_running":true,"next_plan":"Check again","user_reply":""}',
                elapsedMs: 2000,
              };
            }
            return {
              content:
                '{"goal_met":true,"keep_running":false,"next_plan":"","user_reply":""}',
              elapsedMs: 5,
            };
          },
          prefill: async () => {},
          detectMaxModelLen: async () => undefined,
        },
      });
      try {
        await loop.submitTask("Inspect the current screen");
        if (scenario === "new target" || scenario === "expired") {
          expect(messages[1]).not.toContain("image_url");
        } else {
          expect(inputs).toEqual([1, scenario === "evicted sample" ? 22 : 2]);
          expect(messages[1]?.includes("image_url")).toBe(
            scenario !== "same pixels",
          );
        }
      } finally {
        await loop.close();
      }
    },
  );

  it.each([
    "queued",
    "timeout",
    "before settlement",
    "legacy timeout",
    "receipt race",
    "real waiter",
  ] as const)("does not promote pre-action pixels on %s", async (scenario) => {
    const { timeline, frames, capture, tick, clock } = scene();
    capture(1, 100);
    const inputs: Array<number | undefined> = [];
    const legacy = scenario === "legacy timeout" || scenario === "receipt race";
    let waits = 0;
    const loop = new LiveLoop({
      observations: timeline,
      clock,
      params: { postActionSettleMs: 0 },
      frames: {
        latest: () => frames.latest(),
        capture: async () => frames.latest(),
        async waitFresh(after, timeout, signal, accept) {
          waits++;
          if (scenario === "real waiter") {
            const waiting = frames.waitFresh(after, timeout, signal, accept);
            capture(2, 201);
            capture(3, 205);
            return waiting;
          }
          if (legacy) {
            if (scenario === "receipt race") tick(29);
            const early = capture(2, 185, 130);
            tick(430);
            return { frame: early, fresh: false };
          }
          tick(400);
          const early = capture(
            2,
            scenario === "before settlement" ? 210 : 172,
            110,
          );
          loop.pushLive({ frame: early });
          if (scenario === "queued") setImmediate(() => capture(3, 225, 230));
          return { frame: early, fresh: scenario === "before settlement" };
        },
      },
      executor: {
        beginTask() {},
        endTask: async () => {},
        releaseAll: async () => {},
        execute: async (command) => ({
          ...receipt,
          command,
          startedAt: receipt.startedAt + 1,
          completedMonotonicMs: legacy ? undefined : 200,
          settledFrameSeq: legacy ? undefined : 3,
        }),
      },
      model: {
        async *streamFast() {
          inputs.push(timeline.lastModelObservation()?.point.companionSeq);
          yield inputs.length === 1 ? "click 100 100\n" : 'done "ok"\n';
        },
        async completeSlow() {
          return {
            content:
              '{"goal_met":true,"keep_running":false,"next_plan":"","user_reply":""}',
            elapsedMs: 2,
          };
        },
        prefill: async () => {},
        detectMaxModelLen: async () => undefined,
      },
    });
    try {
      const result = await loop.submitTask("Close this dialog");
      expect(waits).toBe(1);
      if (scenario === "queued" || scenario === "real waiter") {
        expect(inputs).toEqual([1, 3]);
        expect(result.status).toBe("completed");
      } else if (scenario === "receipt race") {
        expect(inputs).toEqual([1, 1]);
        expect(result.status).toBe("completed");
        expect(timeline.afterAction(timeline.lastAction()!.id)).toBeUndefined();
      } else {
        expect(inputs).toEqual([1]);
        expect(result.status).toBe("paused");
      }
    } finally {
      await loop.close();
    }
  });
});
