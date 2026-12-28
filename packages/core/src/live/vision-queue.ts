import { computeFrameBlobKey } from "../models/frame-dedup.js";
import {
  isValidVisionShmDescriptor,
  type MediaFrameMetaData,
  type VisionShmDescriptor,
} from "../protocol/types.js";
import type { PreencodeFrameResult } from "./model-client.js";

export const DEFAULT_VISION_JOIN_TIMEOUT_MS = 85;

export interface VisionQueueOptions {
  /** Max bounded wait (ms) when foreground joins a matching in-flight encode. */
  readonly joinTimeoutMs?: number | (() => number);
  /** Returns true when `frame` can use the zero-copy `vision_shm://` preencode path without eager Base64. */
  readonly canUseShm?: (frame: VisionCandidate) => boolean;
}

export interface VisionCandidate {
  readonly jpeg: Uint8Array;
  readonly sessionId: string;
  readonly visionShm?: VisionShmDescriptor;
  readonly reason: "active" | "stable" | "action" | "speech" | "settled";
}

export const PREFLIGHT_CAPTURE_PREFIX = "preflight-";

// A safety inspection must update the action basis, but encoding it competes
// with the action it guards. Explicit verification still takes priority.
export function captureVisionReason(
  meta: MediaFrameMetaData,
  { deduplicated, diffRatio }: { deduplicated: boolean; diffRatio: number },
): VisionCandidate["reason"] | undefined {
  if (meta.verification_cmd_id || meta.last_pointer_marker) return "action";
  if (deduplicated || meta.request_id?.startsWith(PREFLIGHT_CAPTURE_PREFIX))
    return undefined;
  return diffRatio < 0.005 ? "stable" : "active";
}

// Capture normally publishes changed frames at up to 8 fps. Follow short
// transitions, then bound sustained animation and flush its trailing frame.
const QUIET_MS = 180;
const BURST_MS = 750;
const MIN_SPACING_MS = 100;
const MOTION_SPACING_MS = 450;
const INITIAL_BACKOFF_MS = 700;
const MAX_BACKOFF_MS = 2800;

type Pending = VisionCandidate & { offered: number; sustained: boolean };
type Encode = (
  frame: VisionCandidate,
  dataUrl: string | undefined,
  signal: AbortSignal,
) => Promise<PreencodeFrameResult>;

/** Per reader. Frame arrival never aborts useful GPU work or queues a backlog. */
export class VisionQueue {
  #discovery?: Promise<void>;
  #pending?: Pending;
  #keyframe?: Pending;
  #running?: {
    controller: AbortController;
    sessionId: string;
    jpeg: Uint8Array;
    done: Promise<boolean>;
    recheck: boolean;
  };
  #timer?: ReturnType<typeof setTimeout>;
  #lastStart = -Infinity;
  #lastOffer = -Infinity;
  #wasStable = false;
  #burstStart = 0;
  #retryAt = 0;
  #backoff = 0;
  #busy = false;
  readonly #ready = new Map<string, number>();
  readonly #readyFrames: Array<{
    readonly sessionId: string;
    readonly jpeg: Uint8Array;
    readonly expiresAt: number;
  }> = [];

  constructor(
    private readonly encode: Encode,
    private readonly clock = Date.now,
    private readonly confirmed?: (sessionId: string, key: string) => boolean,
    private readonly options?: VisionQueueOptions,
  ) {}

  get canPrimeAction(): boolean {
    return !this.#running && !this.#keyframe && this.clock() >= this.#retryAt;
  }

  waitForReader(probe: Promise<void>, supported: () => boolean): void {
    if (this.#discovery === probe) return;
    this.#discovery = probe;
    const resume = (ready: boolean) => {
      if (this.#discovery !== probe) return;
      this.#discovery = undefined;
      if (ready) this.#schedule();
      else this.#pending = this.#keyframe = undefined;
    };
    void probe.then(
      () => resume(supported()),
      () => resume(false),
    );
  }

  offer(frame: VisionCandidate): void {
    const offered = this.clock();
    if (offered - this.#lastOffer >= QUIET_MS) this.#burstStart = offered;
    this.#lastOffer = offered;
    const stable = frame.reason === "stable";
    const candidate = {
      ...frame,
      offered,
      // A transition to low motion gets one fast sample. A stream of
      // small changes (cursor, clock, etc.) still has a bounded rate.
      sustained:
        offered - this.#burstStart >= BURST_MS && (!stable || this.#wasStable),
    };
    this.#wasStable = stable;
    if (frame.reason === "action" || frame.reason === "speech") {
      this.#keyframe = candidate;
      this.#pending = undefined;
    } else {
      this.#pending = candidate;
      if (frame.reason === "settled") {
        // The loop supplies the latest approved image at task completion.
        this.turnEnded(frame.sessionId);
        return;
      }
    }
    this.#schedule();
  }

  // A foreground turn ending can invalidate a negative /loads probe. It
  // cannot lift a reader's HTTP 429 or error backoff. Always probe again.
  turnEnded(sessionId: string): void {
    if (this.#running?.sessionId === sessionId) this.#running.recheck = true;
    const latest = this.#pending ?? this.#keyframe;
    if (latest?.sessionId !== sessionId) return;
    this.#keyframe = undefined;
    this.#pending = { ...latest, reason: "settled" };
    if (this.#busy) this.#retryAt = 0;
    this.#busy = false;
    this.#schedule();
  }

  clear(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#discovery = undefined;
    this.#pending = this.#keyframe = undefined;
    this.#running?.controller.abort();
    this.#running = undefined;
    this.#lastStart = this.#lastOffer = -Infinity;
    this.#wasStable = false;
    this.#retryAt = this.#backoff = 0;
    this.#busy = false;
    this.#ready.clear();
    this.#readyFrames.length = 0;
  }

  /** Returns true when `jpeg` already completed pre-encoding for `sessionId` within the ready TTL. */
  hasReady(sessionId: string, jpeg: Uint8Array): boolean {
    const now = this.clock();
    for (let i = this.#readyFrames.length - 1; i >= 0; i -= 1) {
      const entry = this.#readyFrames[i]!;
      if (entry.expiresAt <= now) {
        this.#readyFrames.splice(i, 1);
        continue;
      }
      if (
        entry.sessionId === sessionId &&
        (entry.jpeg === jpeg || Buffer.compare(entry.jpeg, jpeg) === 0)
      ) {
        return true;
      }
    }
    return false;
  }

  // Join only an already running, byte-identical upload. No waiting for
  // sampling, a different image, or a queued request behind the rate limit.
  async join(
    sessionId: string,
    jpeg: Uint8Array,
    signal: AbortSignal,
  ): Promise<boolean> {
    const job = this.#running;
    if (
      !job ||
      job.sessionId !== sessionId ||
      signal.aborted ||
      (job.jpeg !== jpeg && Buffer.compare(job.jpeg, jpeg) !== 0)
    )
      return false;
    const rawTimeout =
      typeof this.options?.joinTimeoutMs === "function"
        ? this.options.joinTimeoutMs()
        : this.options?.joinTimeoutMs;
    const timeoutMs =
      typeof rawTimeout === "number" &&
      Number.isFinite(rawTimeout) &&
      rawTimeout >= 0
        ? Math.round(rawTimeout)
        : DEFAULT_VISION_JOIN_TIMEOUT_MS;
    let joinedOk = false;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        joinedOk = ok;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      signal.addEventListener("abort", onAbort, { once: true });
      void job.done.then((ok) => finish(ok));
    });
    return joinedOk && !signal.aborted;
  }

  #schedule(): void {
    if (this.#running || this.#discovery) return;
    const now = this.clock();
    if (this.#keyframe && now - this.#keyframe.offered > 500)
      this.#keyframe = undefined;
    const frame = this.#keyframe ?? this.#pending;
    if (!frame) return;
    let due = this.#retryAt;
    if (frame.reason === "active" || frame.reason === "stable") {
      // During motion, start on a fresh arrival rather than uploading an
      // old frame at a timer boundary. A quiet tail still gets encoded.
      const sample =
        frame.sustained && frame.offered - this.#lastStart < MOTION_SPACING_MS
          ? frame.offered + QUIET_MS
          : this.#lastStart + MIN_SPACING_MS;
      due = Math.max(due, sample);
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined;
        this.#drain();
      },
      Math.max(0, due - now),
    );
    this.#timer.unref?.();
  }

  #drain(): void {
    const now = this.clock();
    const frame =
      this.#keyframe && now - this.#keyframe.offered <= 500
        ? this.#keyframe
        : this.#pending;
    this.#keyframe = undefined;
    if (frame === this.#pending) this.#pending = undefined;
    if (!frame || now - frame.offered > 3000) return;
    const shm =
      isValidVisionShmDescriptor(frame.visionShm) &&
      this.options?.canUseShm?.(frame) === true
        ? frame.visionShm
        : undefined;
    let dataUrl: string | undefined;
    let key: string;
    if (shm) {
      key = `${frame.sessionId}/shm:${shm.name}:${String(shm.len)}`;
      if (
        (this.#ready.get(key) ?? 0) > now ||
        this.hasReady(frame.sessionId, frame.jpeg)
      ) {
        this.#schedule();
        return;
      }
    } else {
      dataUrl =
        "data:image/jpeg;base64," + Buffer.from(frame.jpeg).toString("base64");
      const blob = computeFrameBlobKey(dataUrl);
      key = frame.sessionId + "/" + blob;
      // The foreground transport can confirm an image while it is queued.
      // Skip redundant work without manufacturing a vision-ready receipt.
      if (
        (this.#ready.get(key) ?? 0) > now ||
        this.confirmed?.(frame.sessionId, blob)
      ) {
        this.#schedule();
        return;
      }
    }
    const controller = new AbortController();
    this.#lastStart = now;
    const done = this.encode(frame, dataUrl, controller.signal)
      .catch(() => undefined)
      .then((result): boolean => {
        if (controller.signal.aborted) return false;
        const recheck = this.#running?.recheck;
        this.#running = undefined;
        this.#busy =
          result?.status === "skipped_busy" && result.httpStatus === undefined;
        let readyOk = false;
        if (result?.ok && result.status === "ready") {
          readyOk = true;
          const expiresAt = this.clock() + 15_000;
          this.#ready.delete(key);
          this.#ready.set(key, expiresAt);
          if (this.#ready.size > 16)
            this.#ready.delete(this.#ready.keys().next().value!);
          this.#readyFrames.push({
            sessionId: frame.sessionId,
            jpeg: frame.jpeg,
            expiresAt,
          });
          if (this.#readyFrames.length > 8) this.#readyFrames.shift();
          this.#backoff = this.#retryAt = 0;
        } else if (
          result?.status === "skipped_busy" ||
          result?.status === "error" ||
          !result
        ) {
          this.#backoff = this.#backoff
            ? Math.min(MAX_BACKOFF_MS, this.#backoff * 2)
            : INITIAL_BACKOFF_MS;
          this.#retryAt = this.clock() + this.#backoff;
          if (!this.#pending && !this.#keyframe) this.#pending = frame;
          if (recheck && this.#busy) this.turnEnded(frame.sessionId);
        }
        this.#schedule();
        return readyOk;
      });
    this.#running = {
      controller,
      done,
      sessionId: frame.sessionId,
      jpeg: frame.jpeg,
      recheck: false,
    };
  }
}
