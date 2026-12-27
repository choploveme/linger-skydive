import { computeFrameBlobKey } from "../models/frame-dedup.js";
import type { VisionShmDescriptor } from "../protocol/types.js";
import type { PreencodeFrameResult } from "./model-client.js";

export interface VisionCandidate {
  readonly jpeg: Uint8Array;
  readonly sessionId: string;
  readonly visionShm?: VisionShmDescriptor;
  readonly reason: "active" | "action" | "speech" | "settled";
}

type Pending = VisionCandidate & { offered: number };
type Encode = (
  frame: VisionCandidate,
  dataUrl: string,
  signal: AbortSignal,
) => Promise<PreencodeFrameResult>;

/** Per reader. Frame arrival never aborts useful GPU work or queues a backlog. */
export class VisionQueue {
  #pending?: Pending;
  #keyframe?: Pending;
  #running?: {
    controller: AbortController;
    sessionId: string;
    dataUrl: string;
    done: Promise<void>;
  };
  #timer?: ReturnType<typeof setTimeout>;
  #next = 0;
  #interval = 350;
  readonly #ready = new Map<string, number>();

  constructor(
    private readonly encode: Encode,
    private readonly clock = Date.now,
  ) {}

  offer(frame: VisionCandidate): void {
    const candidate = { ...frame, offered: this.clock() };
    if (frame.reason === "action" || frame.reason === "speech") {
      this.#keyframe = candidate;
      this.#pending = undefined;
    } else {
      this.#pending = candidate;
    }
    this.#schedule();
  }

  clear(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = this.#keyframe = undefined;
    this.#running?.controller.abort();
    this.#running = undefined;
    this.#next = 0;
    this.#interval = 350;
    this.#ready.clear();
  }

  // Join only an already running, byte-identical upload. No waiting for
  // sampling, a different image, or a queued request behind the rate limit.
  async join(
    sessionId: string,
    dataUrl: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const job = this.#running;
    if (
      !job ||
      job.sessionId !== sessionId ||
      job.dataUrl !== dataUrl ||
      signal.aborted
    )
      return false;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, 12);
      signal.addEventListener("abort", finish, { once: true });
      void job.done.then(finish);
    });
    return true;
  }

  #schedule(): void {
    if (this.#timer || this.#running || (!this.#pending && !this.#keyframe))
      return;
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined;
        this.#drain();
      },
      Math.max(0, this.#next - this.clock()),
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
    const dataUrl =
      "data:image/jpeg;base64," + Buffer.from(frame.jpeg).toString("base64");
    const key = frame.sessionId + "/" + computeFrameBlobKey(dataUrl);
    if ((this.#ready.get(key) ?? 0) > now) {
      this.#schedule();
      return;
    }
    const controller = new AbortController();
    const done = this.encode(frame, dataUrl, controller.signal)
      .catch(() => undefined)
      .then((result) => {
        if (controller.signal.aborted) return;
        this.#running = undefined;
        if (result?.ok && result.status === "ready") {
          this.#ready.delete(key);
          this.#ready.set(key, this.clock() + 15_000);
          if (this.#ready.size > 16)
            this.#ready.delete(this.#ready.keys().next().value!);
          this.#interval = 350;
        } else if (
          result?.status === "skipped_busy" ||
          result?.status === "error" ||
          !result
        ) {
          this.#interval = Math.min(2800, this.#interval * 2);
          if (!this.#pending && !this.#keyframe) this.#pending = frame;
        }
        this.#next = now + this.#interval;
        this.#schedule();
      });
    this.#running = { controller, done, sessionId: frame.sessionId, dataUrl };
  }
}
