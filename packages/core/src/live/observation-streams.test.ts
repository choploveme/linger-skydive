import { afterEach, describe, expect, it, vi } from "vitest";
import { computeFrameBlobKey } from "../models/frame-dedup.js";
import { validateCompanionMessage } from "../protocol/codec.js";
import type { AxElementsData, MediaFrameMetaData } from "../protocol/types.js";
import { LiveFrameStore } from "./frames.js";
import { LiveLoop } from "./loop.js";
import { ObservationStore } from "./observation-store.js";
import { LiveModelClient, type PreencodeFrameResult } from "./model-client.js";
import type { LiveFrame } from "./types.js";
import { VisionQueue, type VisionCandidate } from "./vision-queue.js";

function frame(id: number, seq = id): LiveFrame {
  return {
    seq,
    companionSeq: id,
    frameGen: 1,
    jpeg: Uint8Array.of(seq),
    width: 100,
    height: 60,
    ts: 1000 + id,
    captureMonotonicMs: 100 + id,
  };
}
function meta(seq: number): MediaFrameMetaData {
  return {
    seq,
    frame_gen: 1,
    display_id: 1,
    width: 100,
    height: 60,
    scale: 1,
    active_display_rect: [0, 0, 100, 60],
    displays: [],
    cursor: { x: 0, y: 0 },
    capture_pid: 21,
    capture_bundle_id: "app",
  };
}
function table(id: number, generation = 1): AxElementsData {
  return {
    table_id: String(id),
    frame_seq: 1,
    target_bundle_id: "app",
    target_pid: 21,
    truncated: false,
    scan: { id, revision: id, generation, started_ms: 110, finished_ms: 120 },
    selected_text: "hidden",
    elements: [
      {
        n: 1,
        role: "AXTextField",
        name: "hidden",
        value: "hidden",
        bounds: [0, 0, 10, 10],
        actions: [],
        is_focused_editable: true,
      },
    ],
  };
}
function candidate(
  id: number,
  reason: VisionCandidate["reason"] = "active",
): VisionCandidate {
  return { jpeg: Uint8Array.of(id), sessionId: "s", reason };
}
const ready: PreencodeFrameResult = { ok: true, status: "ready" };
afterEach(() => vi.useRealTimers());

describe("admitted observations", () => {
  it("distinguishes freshly observed identical bytes from changed pixels and supports cancellation", async () => {
    const store = new LiveFrameStore({ clock: () => 1000 });
    const ingest = (seq: number, content: number) =>
      store.ingestCompanionFrame(
        {
          ...meta(seq),
          capture_monotonic_ms: seq,
          luma_grid_64x36_b64: Buffer.alloc(2304, content).toString("base64"),
        },
        Uint8Array.of(255, 216, content, 255, 217),
      ).frame;
    const first = ingest(1, 1);
    const observed = store.waitFresh(1, 100);
    const changed = store.waitChangedAfter(first, 1, 100);
    const same = ingest(2, 1);
    expect(same.seq).toBe(first.seq);
    expect(await observed).toEqual({ frame: same, fresh: true });
    const next = ingest(3, 2);
    expect(await changed).toEqual({ frame: next, fresh: true });
    const ac = new AbortController();
    const cancelled = store.waitFresh(3, 30000, ac.signal);
    ac.abort();
    expect(await cancelled).toEqual({ fresh: false });
  });
  it("can use hints from a scan spanning a later image without treating it as an action table", () => {
    const store = new ObservationStore(() => 1100);
    store.record(frame(1), meta(1));
    const during = { ...frame(2), captureMonotonicMs: 114 };
    const after = { ...frame(3), captureMonotonicMs: 121 };
    store.record(during, meta(2));
    const original = table(1);
    expect(store.recordAx(original)).toBe(true);
    expect(store.hint(during, 0)).toContain("editable focused");
    expect(original.frame_seq).toBe(1);
    store.record(after, meta(3));
    expect(store.hint(after, 0)).toBeUndefined();
  });
  it("uses verification only for hints and leaves the original table anchored", () => {
    const store = new ObservationStore(() => 1100);
    const first = frame(1),
      second = frame(2);
    store.record(first, meta(1));
    const original = table(1);
    store.recordAx(original);
    store.record(second, meta(2));
    expect(store.hint(second, 0)).toBeUndefined();
    const proof = {
      frame_seq: 2,
      table_id: "1",
      target_pid: 21,
      target_bundle_id: "app",
      scan: { ...original.scan!, id: 2 },
    };
    expect(store.verify({ ...proof, table_id: "other" })).toBe(false);
    expect(store.verify(proof)).toBe(true);
    expect(store.hint(second, 0)).toContain("editable focused");
    expect(original.frame_seq).toBe(1);
    expect(store.verify(proof)).toBe(false);
    expect(store.invalidate({ ...proof, ax_generation: 2 })).toBe(true);
    expect(store.verify({ ...proof, scan: { ...proof.scan, id: 3 } })).toBe(
      false,
    );
  });
  it("freezes an admitted frame and bounded AX facts for a real Fast step, then runs without AX", async () => {
    const store = new ObservationStore(() => 1100);
    const first = frame(1),
      second = frame(2);
    store.record(first, meta(1));
    store.recordAx(table(1));
    const inputs: string[] = [];
    let current = first;
    const loop = new LiveLoop({
      clock: () => 1100,
      observations: store,
      frames: {
        latest: () => current,
        capture: async () => current,
        waitFresh: async () => ({ frame: current, fresh: true }),
      },
      executor: {
        beginTask: () => {},
        endTask: async () => {},
        releaseAll: async () => {},
        execute: async (command) => ({
          command,
          ok: true,
          startedAt: 1100,
          finishedAt: 1100,
        }),
      },
      model: {
        async *streamFast(messages) {
          inputs.push(JSON.stringify(messages.at(-1)));
          yield 'done "ok"\n';
        },
        completeSlow: async () => ({ content: "ok", elapsedMs: 0 }),
        prefill: async () => {},
        detectMaxModelLen: async () => undefined,
      },
    });
    try {
      await loop.submitTask("What is focused?");
      current = second;
      store.record(second, meta(2));
      await loop.submitTask("Describe the screen");
      expect(inputs[0]).toContain("editable focused");
      expect(inputs[0]).not.toContain("hidden");
      expect(inputs[1]).not.toContain("editable focused");
      expect(inputs[1]).toContain("data:image/jpeg;base64,Ag==");
    } finally {
      await loop.close();
    }
  });
  it("advances identical observations and ignores late scans, actions and target changes", () => {
    let now = 1100;
    const store = new ObservationStore(() => now);
    const first = frame(1),
      same = frame(2, 1),
      next = frame(3);
    store.record(first, meta(1));
    store.record(same, meta(2));
    expect(store.select(first)).toBe(same);
    expect(store.recordAx(table(3))).toBe(true);
    expect(store.recordAx(table(2))).toBe(false);
    expect(store.hint(same, 0)).toBe(
      "[AX hints, verify visually] editable focused",
    );
    expect(store.hint(same, 1100)).toBeUndefined();
    expect(store.invalidate({ ...table(3), ax_generation: 2 })).toBe(true);
    expect(store.hint(same, 0)).toBeUndefined();
    expect(store.recordAx(table(4))).toBe(false);
    expect(store.recordAx(table(5, 2))).toBe(true);
    expect(store.invalidate({ ...table(5), ax_generation: 2 })).toBe(false);
    now += 1600;
    expect(store.hint(same, 0)).toBeUndefined();
    store.record(next, meta(3));
    expect(store.record(first, meta(1))).toBe("stale");
    expect(store.hint(next, 0)).toBeUndefined();
    expect(store.record(frame(4), { ...meta(4), capture_pid: 22 })).toBe(
      "changed",
    );
    expect(store.recordAx(table(6, 2))).toBe(false);
    expect(store.select(next)).toBe(next);
    expect(store.record(frame(5), { ...meta(5), secure_input: true })).toBe(
      "blocked",
    );
    expect(store.recordAx(table(7, 2))).toBe(false);
  });
  it("checks scan ordering and owner fields on the wire, allowing legacy tables", () => {
    const env = {
      type: "ax.elements",
      seq: 1,
      ts: 110,
      id: "ax",
      data: table(1),
    };
    expect(validateCompanionMessage(env).data).toMatchObject({
      scan: { id: 1 },
    });
    expect(() =>
      validateCompanionMessage({
        ...env,
        data: { ...table(1), scan: { ...table(1).scan, finished_ms: 20 } },
      }),
    ).toThrow();
    expect(
      validateCompanionMessage({
        ...env,
        data: { ...table(1), scan: undefined },
      }).type,
    ).toBe("ax.elements");
    const invalidated = {
      ...env,
      type: "ax.invalidated",
      data: {
        frame_seq: 1,
        target_pid: 21,
        target_bundle_id: "app",
        ax_generation: 2,
      },
    };
    expect(validateCompanionMessage(invalidated).type).toBe("ax.invalidated");
    expect(() =>
      validateCompanionMessage({
        ...invalidated,
        data: { ...invalidated.data, target_pid: 0 },
      }),
    ).toThrow();
  });
});

describe("asynchronous vision sampling", () => {
  it("finishes the running image, keeps one keyframe and the latest ordinary candidate", async () => {
    vi.useFakeTimers();
    const ids: number[] = [];
    let finish!: (r: PreencodeFrameResult) => void;
    const queue = new VisionQueue(async (f) => {
      ids.push(f.jpeg[0]!);
      if (ids.length === 1)
        return new Promise<PreencodeFrameResult>((resolve) => {
          finish = resolve;
        });
      return ready;
    });
    queue.offer(candidate(1));
    await vi.advanceTimersByTimeAsync(1);
    queue.offer(candidate(2));
    queue.offer(candidate(3, "action"));
    for (let i = 4; i <= 20; i++) queue.offer(candidate(i));
    await vi.advanceTimersByTimeAsync(300);
    expect(ids).toEqual([1]);
    finish(ready);
    await vi.advanceTimersByTimeAsync(400);
    expect(ids).toEqual([1, 3, 20]);
    queue.offer(candidate(20));
    await vi.advanceTimersByTimeAsync(400);
    expect(ids).toEqual([1, 3, 20]);
    queue.clear();
  });
  it("backs off busy readers and cancels pending and in-flight work", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const queue = new VisionQueue(async (_f, _url, signal) => {
      signals.push(signal);
      if (signals.length === 1) return { ok: false, status: "skipped_busy" };
      return new Promise<PreencodeFrameResult>(() => {});
    });
    queue.offer(candidate(1));
    await vi.advanceTimersByTimeAsync(699);
    expect(signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(signals).toHaveLength(2);
    queue.offer(candidate(2));
    queue.clear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(signals[1]?.aborted).toBe(true);
    expect(signals).toHaveLength(2);
  });
  it("only joins the same session and byte-identical foreground request for up to 12 ms", async () => {
    vi.useFakeTimers();
    const queue = new VisionQueue(() => new Promise(() => {}));
    queue.offer(candidate(1));
    await vi.advanceTimersByTimeAsync(1);
    const signal = new AbortController().signal;
    await queue.join("other", "data:image/jpeg;base64,AQ==", signal);
    await queue.join("s", "data:image/jpeg;base64,Ag==", signal);
    let released = false;
    const wait = queue
      .join("s", "data:image/jpeg;base64,AQ==", signal)
      .then(() => {
        released = true;
      });
    await vi.advanceTimersByTimeAsync(11);
    expect(released).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(released).toBe(true);
    queue.clear();
  });
  it.each(["ready", "invalid", "pending", "cancelled"])(
    "uses exact receipts on chat and falls back inline (%s)",
    async (mode) => {
      vi.useFakeTimers();
      const url = "data:image/jpeg;base64,AQ==";
      const key = computeFrameBlobKey(url);
      let body = "";
      const calls: string[] = [];
      const client = new LiveModelClient({
        provider: "openai-compatible",
        model: "qwen",
        baseUrl: "http://127.0.0.1:3425/v1",
        frameDedup: true,
        sessionId: "s",
        fetchFn: async (input, init) => {
          const path =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          calls.push(path);
          if (path.endsWith("/loads")) return Response.json({ idle: true });
          if (path.endsWith("/preencode")) {
            expect(
              JSON.parse(typeof init?.body === "string" ? init.body : "")
                .image_url,
            ).toBe(url);
            if (mode === "cancelled") client.clearVisionFrames();
            return Response.json({
              status: mode === "pending" ? "pending" : "ready",
              image_id: mode === "invalid" ? "b".repeat(24) : key,
            });
          }
          body = typeof init?.body === "string" ? init.body : "";
          return new Response(
            'data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });
      client.offerVisionFrame(candidate(1));
      await vi.advanceTimersByTimeAsync(5);
      expect(calls.some((path) => path.endsWith("/preencode"))).toBe(true);
      for await (const _chunk of client.streamFast(
        [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url } }],
          },
        ],
        new AbortController().signal,
      )) {
        /* drain */
      }
      expect(body).toContain(mode === "ready" ? "linger-blob://" + key : url);
      client.clearVisionFrames();
    },
  );
  it("never probes public or disabled readers for speculative images", async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => new Response());
    for (const [baseUrl, frameDedup] of [
      ["https://example.org/v1", true],
      ["http://127.0.0.1:3425/v1", false],
    ] as const) {
      const client = new LiveModelClient({
        provider: "openai-compatible",
        model: "x",
        baseUrl,
        frameDedup,
        fetchFn,
      });
      client.offerVisionFrame(candidate(1));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
