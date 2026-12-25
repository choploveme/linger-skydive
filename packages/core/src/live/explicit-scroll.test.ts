import { describe, expect, it } from "vitest";
import type {
  AxElementsData,
  ComputerCommandsData,
  MediaFrameMetaData,
} from "../protocol/types.js";
import { CompanionExecutor } from "./companion-executor.js";
import { LiveFrameStore } from "./frames.js";
import { LiveLoop } from "./loop.js";

const bounds = [-1024, 0, 1024, 576] as const;
const bundle = "org.example.browser";
const windowEntry = {
  n: 1,
  role: "AXWindow",
  window_id: 7,
  enabled: true,
  actions: [],
  bounds,
  name: "Window",
};
const pane = { ...windowEntry, n: 2, role: "AXWebArea", name: "Page" };
const elements = [windowEntry, pane];

// A deterministic 64x36 native luma grid. Positive scroll moves page content
// towards the top/left. Test the actual frame store, executor and loop together.
function grid(dx: number, dy: number) {
  return Buffer.from(
    Array.from({ length: 64 * 36 }, (_, i) => {
      const x = (i % 64) + dx,
        y = Math.floor(i / 64) + dy;
      const v = Math.sin(x * 132.91 + y * 781.2) * 23542;
      return Math.floor((v - Math.floor(v)) * 255);
    }),
  ).toString("base64");
}

function harness(
  options: {
    meta?: Partial<MediaFrameMetaData>;
    ax?: Partial<AxElementsData>;
    after?: Partial<MediaFrameMetaData>;
    movement?: [number, number];
    modelCommand?: string;
    reject?: "stale_context" | "stale_lease_epoch";
    stop?: boolean;
    screen?: boolean;
    privacy?: boolean;
  } = {},
) {
  let now = 1700000000000;
  const clock = () => now;
  const frames = new LiveFrameStore({ clock });
  const calls = { fast: 0, slow: 0 };
  const sent: ComputerCommandsData[] = [];
  const executor = new CompanionExecutor({
    targetOs: "macos",
    getCoordinateSpace: () => "norm1000",
    getMode: () => "drive",
    getSessionId: () => "scroll-test",
    clock,
    isScreenCaptureAvailable: () => options.screen !== false,
    isSecureInputActive: () => !!options.privacy,
    transport: {
      isClientConnected: true,
      sendJson<T extends object>(type: string, data: T) {
        if (type !== "computer.commands") return true;
        const payload = data as unknown as ComputerCommandsData;
        const scroll = payload.cmds[0]?.verb === "scroll";
        if (scroll) sent.push(payload);
        queueMicrotask(() => {
          if (scroll && options.stop) void loop.stop("user_stop");
          if (scroll && options.reject) {
            executor.onCommandResult({
              cmd_id: payload.cmd_id,
              ok: false,
              status: "error",
              code: options.reject,
            });
            return;
          }
          if (scroll) {
            now += 8;
            present(2);
          }
          executor.onCommandResult({
            cmd_id: payload.cmd_id,
            ok: true,
            status: "succeeded",
            code: "ok",
            completed_monotonic_ms: now - 1,
            post_state: { settled_frame_seq: 2 },
          });
        });
        return true;
      },
    },
  });
  function present(seq: number) {
    const meta: MediaFrameMetaData = {
      seq,
      frame_gen: 1,
      width: 1024,
      height: 576,
      display_id: 1,
      active_display_rect: bounds,
      displays: [],
      scale: 1,
      cursor: { x: -512, y: 288 },
      capture_pid: 42,
      frontmost_bundle_id: bundle,
      capture_bundle_id: bundle,
      frontmost_app: "Browser",
      capture_monotonic_ms: now,
      luma_grid_64x36_b64:
        seq === 1 ? grid(0, 0) : grid(...(options.movement ?? [0, 9])),
      ...options.meta,
      ...(seq > 1 ? options.after : {}),
    };
    executor.onFrameMeta(meta);
    executor.onAxElements({
      frame_seq: seq,
      table_id: "t" + seq,
      target_pid: 42,
      target_bundle_id: bundle,
      truncated: false,
      elements,
      ...options.ax,
    });
    return frames.ingestCompanionFrame(meta, Uint8Array.of(1, seq, 3)).frame;
  }
  const first = present(1);
  const loop = new LiveLoop({
    os: "macos",
    frames,
    executor,
    clock,
    sleep: async (ms) => {
      now += ms;
    },
    getCoordinateSpace: () => "norm1000",
    model: {
      lastTtftMs: 123,
      lastUsage: { promptTokens: 87, completionTokens: 50 },
      async *streamFast() {
        calls.fast++;
        now += 250;
        yield calls.fast === 1
          ? (options.modelCommand ?? "scroll 500 500 0 144\n")
          : "done\n";
      },
      async completeSlow() {
        calls.slow++;
        now += 400;
        return {
          elapsedMs: 400,
          content:
            '{"task_completed":true,"should_continue":false,"next_action_plan":""}',
        };
      },
      async detectMaxModelLen() {
        return undefined;
      },
      async prefill() {},
    },
  });
  return {
    first,
    present,
    executor,
    loop,
    calls,
    sent,
    advance: (ms: number) => {
      now += ms;
    },
    async close() {
      await loop.close();
      executor.dispose();
    },
  };
}

describe("explicit wheel gesture", () => {
  it.each([
    ["再往下滑。", 0, 9, 0, 144],
    ["向上滑动", 0, -9, 0, -144],
    ["scroll left", -16, 0, -256, 0],
    ["往右滚一下", 16, 0, 256, 0],
    ["往下滑往下滑。", 0, 9, 0, 144],
  ] as const)(
    "verifies %s on the current display without model calls",
    async (goal, mx, my, dx, dy) => {
      const h = harness({ movement: [mx, my] });
      try {
        const res = await h.loop.submitTask(goal, "voice");
        expect(h.calls).toEqual({ fast: 0, slow: 0 });
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]?.input_capture_pid).toBe(42);
        expect(h.sent[0]?.cmds[0]?.line).toBe(
          ["scroll", -512, 288, dx, dy].join(" "),
        );
        expect(res.ttftMs).toBeUndefined();
        expect(res.status).toBe("completed");
      } finally {
        await h.close();
      }
    },
  );

  it.each([
    "往上",
    "往下滑两次",
    "往下滑到最底部",
    "向下滑然后点开第一项",
    "不要往下滑",
    "往下滑？",
    "按住往下滑",
    "scroll down and click",
    "往下滑往上滑",
  ])("does not shorten %s", async (goal) => {
    const h = harness();
    try {
      expect(h.executor.prepareScroll(goal, h.first)).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  it("falls through to the normal model path on incomplete AX", async () => {
    const h = harness({ ax: { truncated: true } });
    try {
      const res = await h.loop.submitTask("往下滑", "voice");
      expect(h.calls.fast).toBeGreaterThan(0);
      expect(res.ttftMs).toBe(123);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]?.input_capture_pid).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  const blocked: Record<string, Parameters<typeof harness>[0]> = {
    "delayed capture": { meta: { capture_ntp_ms: 1699999999400 } },
    "missing image": { meta: { luma_grid_64x36_b64: "" } },
    "small viewport": {
      ax: { elements: [windowEntry, { ...pane, bounds: [-530, 260, 48, 48] }] },
    },
    "stale AX": { ax: { frame_seq: 0 } },
    "missing window": { ax: { elements: [pane] } },
    "multiple panes": { ax: { elements: [...elements, { ...pane, n: 3 }] } },
    "another window": {
      ax: { elements: [windowEntry, { ...pane, window_id: 8 }] },
    },
    "focused editor": {
      ax: {
        elements: [
          ...elements,
          { ...pane, n: 3, role: "AXTextField", is_focused_editable: true },
        ],
      },
    },
    "slider under pointer": {
      ax: { elements: [...elements, { ...pane, n: 3, role: "AXSlider" }] },
    },
    disabled: { ax: { elements: [windowEntry, { ...pane, enabled: false }] } },
    dialog: { ax: { elements: [{ ...windowEntry, in_dialog: true }, pane] } },
    "wrong owner": { meta: { capture_pid: 43 } },
    "different foreground app": {
      meta: { frontmost_bundle_id: "org.example.other" },
    },
    "off-screen cursor": { meta: { cursor: { x: 15, y: 20 } } },
    "human takeover": { meta: { resume_ready: false } },
    "secure input": { meta: { secure_input: true } },
    ROI: { meta: { roi_rect: bounds } },
    "ROI at native resolution": { meta: { roi_native_1x: true } },
    "screen capture revoked": { screen: false },
    "privacy hold": { privacy: true },
  };
  it.each(Object.keys(blocked))("falls through for %s", async (name) => {
    const h = harness(blocked[name]);
    try {
      expect(h.executor.prepareScroll("往下滑", h.first)).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  it("does not plan against stale frames", async () => {
    const h = harness();
    try {
      h.advance(501);
      expect(h.executor.prepareScroll("往下滑", h.first)).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  it.each(["frame", "permission or speech epoch"] as const)(
    "rechecks %s before dispatch",
    async (change) => {
      const h = harness();
      try {
        let allowed = true;
        h.executor.beginTask();
        const plan = h.executor.prepareScroll(
          "往下滑",
          h.first,
          () => allowed,
        )!;
        if (change === "frame") h.present(2);
        else allowed = false;
        expect(
          (
            await h.executor.execute(
              plan.command,
              h.first,
              new AbortController().signal,
            )
          ).ok,
        ).toBe(false);
        expect(h.sent).toHaveLength(0);
        await h.executor.endTask();
      } finally {
        await h.close();
      }
    },
  );

  const unconfirmed: Record<string, Parameters<typeof harness>[0]> = {
    unchanged: { movement: [0, 0] },
    opposite: { movement: [0, -9] },
    "other axis": { movement: [12, 0] },
    "cursor blink": {
      after: {
        luma_grid_64x36_b64: Buffer.from(grid(0, 0), "base64")
          .fill(0, 256, 263)
          .toString("base64"),
      },
    },
    "display changed": { after: { display_id: 2 } },
    "app switched": { after: { frontmost_bundle_id: "org.example.other" } },
    "human takeover": { after: { interruption_revision: 1 } },
    "capture epoch changed": { after: { exclusion_epoch: 2 } },
    "stale context": { reject: "stale_context" },
    "stale lease": { reject: "stale_lease_epoch" },
  };
  it.each(Object.keys(unconfirmed))(
    "does not complete or replay on %s",
    async (name) => {
      const h = harness(unconfirmed[name]);
      try {
        const res = await h.loop.submitTask("往下滑", "voice");
        expect(res.status).toBe("paused");
        expect(h.calls).toEqual({ fast: 0, slow: 0 });
        expect(h.sent).toHaveLength(1);
      } finally {
        await h.close();
      }
    },
  );

  it("honors a stop even with a late successful receipt", async () => {
    const h = harness({ stop: true });
    try {
      const res = await h.loop.submitTask("往下滑", "voice");
      expect(res.status).toBe("cancelled");
      expect(h.sent).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});
