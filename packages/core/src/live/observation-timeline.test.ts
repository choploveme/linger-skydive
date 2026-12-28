import { describe, expect, it } from "vitest";
import type { AxElementsData, MediaFrameMetaData } from "../protocol/types.js";
import { LiveFrameStore } from "./frames.js";
import { compareObservations } from "./observation-diff.js";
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
    expect(t.atOrBeforeCapture(200)).toBe(stale);
    expect(t.afterAction(id, stale)).toBeUndefined();
    expect(t.afterAction(id)).toMatchObject({
      nativeCaptureMs: 220,
      receivedAtMs: 50,
    });
    expect(t.lastAction()?.receipt).toMatchObject({
      completedMonotonicMs: 200,
      receivedAtMs: 60,
    });
    const hint = t.actionHint(after);
    expect(hint).toContain("changed grid cells");
    expect(hint).toContain("AX removed [dialog open]");
    expect(hint).not.toContain("private");
    expect(t.actionHint(stale)).toBeUndefined();
    tick(1501, -1000);
    expect(t.afterAction(id)).toBeUndefined();
  });

  it("separates changes during inference from changes after dispatch", () => {
    const { timeline: t, capture, tick } = scene();
    const seen = capture(1, 100);
    const input = t.recordModelInput(seen, "fast");
    const advanced = capture(2, 130, 200);
    t.finishAction(t.beginAction(seen, input), receipt);
    const repeat = capture(3, 215, 200);
    expect(t.diffSinceLastObservation()?.visualRatio).toBeGreaterThan(0.9);
    expect(t.actionHint(repeat)).toContain("no sampled visual change");
    t.recordModelInput(repeat, "slow");
    expect(t.diffSinceLastObservation(advanced)).toBeUndefined();
    tick(1501);
    const late = capture(4, 1800, 140);
    expect(t.actionHint(late)).toBeUndefined();
    t.resetTask();
    expect(t.diffSinceLastObservation()).toBeUndefined();
  });

  it("requires native ordering or a settled sequence, and honors both when present", () => {
    const { timeline: t, capture } = scene();
    const before = capture(1, 100);
    const id = t.beginAction(before)!;
    t.finishAction(id, { ...receipt, settledFrameSeq: 3 });
    expect(t.actionHint(capture(2, 210))).toBeUndefined();
    const next = capture(3, 220);
    expect(t.actionHint(next)).toContain("no sampled visual change");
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
    expect(t.atOrBeforeCapture(999)).toBe(next);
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
    expect(t.actionHint(second)).not.toContain("dialog");
    expect(t.hint(second, 0)).toBeUndefined();
    scan(second, 3, 215, true, true);
    expect(t.actionHint(second)).not.toContain("dialog");
    scan(second, 4, 230, true);
    expect(t.hint(second, receipt.finishedAt)).toContain("dialog open");
    expect(t.actionHint(second)).toContain("AX added [dialog open]");
    expect(t.beforeAction(id)?.ax?.facts).toEqual([]);
    expect(t.actionHint(second)).not.toContain("private");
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
    expect(t.actionHint(late)).toBeUndefined();
    expect(t.actionHint(combined)).toBeUndefined();
    const third = t.beginAction(combined)!;
    expect(t.lastAction()?.modelInputId).toBeUndefined();
    expect(t.beforeAction(third)?.companionSeq).toBe(3);
    t.finishAction(third, { ...receipt, completedMonotonicMs: 290 });
    expect(t.actionHint(capture(4, 300, 170))).toContain("changed grid cells");
  });

  it("masks the crosshair, skips absent grids and never inherits a missing capture timestamp", async () => {
    const { timeline: t, frames, capture } = scene();
    const first = capture(1, 100);
    const marked = capture(2, 210, 11, 42, [160, 90]);
    expect(marked.pointerMarker).toEqual([160, 90]);
    expect(compareObservations(first, marked).visualRatio).toBe(0);
    expect(
      compareObservations(first, { ...marked, pointerMarker: undefined })
        .visualRatio,
    ).toBeGreaterThan(0);
    expect(
      compareObservations(first, { ...marked, jpeg: Uint8Array.of(0) })
        .visualRatio,
    ).toBeUndefined();
    const repeat = capture(3, undefined, 11);
    expect(repeat.seq).toBe(marked.seq);
    expect(repeat.pointerMarker).toBeUndefined();
    expect(repeat.captureMonotonicMs).toBeUndefined();
    expect(t.atOrBeforeCapture(250)).toBe(marked);
    expect((await frames.waitFresh(200, 1)).fresh).toBe(false);
  });

  it("ignores a pre-action scan that extends past completion even if the next scan is newer", () => {
    const { timeline: t, capture, scan } = scene();
    const first = capture(1, 100);
    scan(first, 1, 195, true);
    t.finishAction(t.beginAction(first), receipt);
    const next = capture(2, 220, 230);
    scan(next, 2, 225, false);
    expect(t.actionHint(next)).toContain("changed grid cells");
    expect(t.actionHint(next)).not.toContain("AX");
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
    expect(t.atOrBeforeCapture(5000)).toBeUndefined();
  });

  it("freezes ready timing at selection and ignores a late upload after invalidation", () => {
    const { timeline: t, capture, tick } = scene();
    const f = capture(1, 100);
    const ready = t.startVision(f)!;
    t.recordModelInput(f, "fast");
    const initial = t.lastModelObservation();
    tick(27);
    ready("key");
    t.recordModelInput(f, "slow");
    expect(initial?.point.vision?.readyAtMs).toBeUndefined();
    expect(t.lastModelObservation()?.point.vision).toEqual({
      startedAtMs: 10,
      readyAtMs: 37,
      imageId: "key",
    });
    const late = t.startVision(f)!;
    t.clear();
    late("old");
    t.recordModelInput(capture(2, 140), "fast");
    expect(t.lastModelObservation()?.point.vision).toBeUndefined();
  });

  it("gives Fast and review the same bounded evidence without resending a marked image", async () => {
    const { timeline: t, capture, tick, scan, clock } = scene();
    let current = capture(1, 100);
    scan(current, 1, 105, true);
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
          current = capture(2, 220, 190);
          scan(current, 2, 225, false);
          return { ...receipt, command, settledFrameSeq: 2 };
        },
      },
      model: {
        async *streamFast(messages) {
          fast.push(JSON.stringify(messages.at(-1)));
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
        expect(prompt).toContain("AX removed [dialog open]");
        expect(prompt).toContain("changed grid cells");
        expect(prompt).not.toContain("private");
      }
      expect(t.lastModelObservation()).toMatchObject({
        gear: "slow",
        point: { companionSeq: 2 },
      });
    } finally {
      await loop.close();
    }
  });
});
