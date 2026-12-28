import { describe, expect, it, vi } from "vitest";
import type { MediaFrameMetaData } from "../protocol/types.js";
import { LiveFrameStore } from "./frames.js";
import { LiveLoop } from "./loop.js";
import { ObservationStore } from "./observation-store.js";
import type { LiveActionResult } from "./types.js";

function scene() {
  let wall = 1_800_000_000_000;
  const timeline = new ObservationStore(() => wall);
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
  return {
    timeline,
    frames,
    capture,
    tick(ms: number) {
      wall += ms;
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
      const inputs: number[] = [];
      const messages: string[] = [];
      let reviews = 0;
      const loop = new LiveLoop({
        observations: timeline,
        frames,
        clock,
        diffRatio: () => (scenario === "evicted sample" ? 1 : 0),
        executor: {
          beginTask() {},
          freezeActionBasis(frame) {
            inputs.push(frame.companionSeq);
          },
          endTask: async () => {},
          releaseAll: async () => {},
          execute: async (command) => ({ ...receipt, command }),
        },
        model: {
          async *streamFast(prompt) {
            messages.push(JSON.stringify(prompt.at(-1)));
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
    "late native time",
  ] as const)("does not promote pre-action pixels on %s", async (scenario) => {
    const { timeline, frames, capture, tick, clock } = scene();
    capture(1, 100);
    const inputs: number[] = [];
    const legacy = scenario === "legacy timeout" || scenario === "receipt race";
    // One run opts into the separate diff consumer's hooks.
    const hooks = {
      recordModelInput: vi.fn(() => 11),
      beginAction: vi.fn(() => 22),
      finishAction: vi.fn(),
    };
    if (scenario === "queued") Object.assign(timeline, hooks);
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
          if (scenario === "real waiter" || scenario === "late native time") {
            const waiting = frames.waitFresh(after, timeout, signal, accept);
            if (scenario === "late native time") capture(3, 180);
            else capture(2, 201);
            capture(4, 205);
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
        freezeActionBasis(frame) {
          inputs.push(frame.companionSeq);
        },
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
      if (scenario === "queued") {
        expect(hooks.beginAction).toHaveBeenCalledWith(
          expect.objectContaining({ companionSeq: 1 }),
          11,
        );
        expect(hooks.finishAction).toHaveBeenCalledWith(
          22,
          expect.objectContaining({ settledFrameSeq: 3 }),
        );
      }
      if (
        scenario === "queued" ||
        scenario === "real waiter" ||
        scenario === "late native time"
      ) {
        expect(inputs).toEqual([1, scenario === "queued" ? 3 : 4]);
        expect(result.status).toBe("completed");
      } else if (scenario === "receipt race") {
        expect(inputs).toEqual([1, 1]);
        expect(result.status).toBe("completed");
      } else {
        expect(inputs).toEqual([1]);
        expect(result.status).toBe("paused");
      }
    } finally {
      await loop.close();
    }
  });
});
