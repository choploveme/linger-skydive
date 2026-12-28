import type {
  AxElementsData,
  AxInvalidatedData,
  AxVerifiedData,
  MediaFrameMetaData,
} from "../protocol/types.js";
import type { LiveActionResult, LiveFrame } from "./types.js";
import { capturedAfterAction, hostMonotonicClock } from "./observation-time.js";
import {
  axFacts,
  compareObservations,
  formatActionDiff,
  type AxSnapshot,
  type ObservationDiff,
} from "./observation-diff.js";

interface Capture {
  readonly frame: LiveFrame;
  readonly receivedAtMs: number;
  vision?: VisionTiming;
}

interface VisionTiming {
  readonly startedAtMs: number;
  readonly readyAtMs?: number;
  readonly imageId?: string;
}

/** No pixels, AX values or actionable handles. Capture and scan times are
 * native. Arrival and encode timing use the host monotonic clock. */
export interface ObservationPoint {
  readonly companionSeq: number;
  readonly seq: number;
  readonly nativeCaptureMs?: number;
  readonly receivedAtMs: number;
  readonly ax?: AxSnapshot;
  readonly vision?: VisionTiming;
}

interface ModelInput {
  readonly id: number;
  readonly gear: "fast" | "slow";
  readonly atMs: number;
  readonly point: ObservationPoint;
}

interface Action {
  readonly id: number;
  readonly modelInputId?: number;
  readonly dispatchedAtMs: number;
  readonly before?: ObservationPoint;
  receipt?: {
    readonly receivedAtMs: number;
    readonly completedMonotonicMs?: number;
    readonly settledFrameSeq?: number;
  };
}

const MAX_AGE_MS = 1500;

/** Only references to admitted live frames, never a second JPEG/AX transport. */
export class ObservationStore {
  #frames: Capture[] = [];
  #nextId = 0;
  #lastInput?: ModelInput;
  #action?: Action;
  #bytes = 0;
  #scope = "";
  #pid: number | undefined;
  #bundle: string | undefined;
  #generation = 0;
  #scanId = 0;
  #ax:
    | {
        table: AxElementsData;
        facts?: AxSnapshot["facts"];
        scan: AxVerifiedData["scan"];
        receivedWallMs: number;
        receivedAtMs: number;
        frame: LiveFrame;
      }
    | undefined;

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly monotonic: () => number = hostMonotonicClock(clock),
  ) {}

  resetTask(): void {
    this.#lastInput = undefined;
    this.#action = undefined;
  }

  clear(): void {
    this.resetTask();
    this.#frames = [];
    this.#scope = "";
    this.#bytes = this.#generation = this.#scanId = 0;
    this.#ax = undefined;
    this.#pid = this.#bundle = undefined;
  }

  record(
    frame: LiveFrame,
    meta: MediaFrameMetaData,
  ): "new" | "changed" | "stale" | "blocked" {
    if (frame.secureInput || meta.secure_input) {
      this.clear();
      return "blocked";
    }
    const previous = this.#frames.at(-1)?.frame;
    if (
      previous &&
      (frame.companionSeq <= previous.companionSeq ||
        frame.frameGen < previous.frameGen ||
        (frame.captureMonotonicMs !== undefined &&
          previous.captureMonotonicMs !== undefined &&
          frame.captureMonotonicMs < previous.captureMonotonicMs))
    )
      return "stale";
    const bundle = meta.capture_bundle_id ?? meta.frontmost_bundle_id;
    const scope = JSON.stringify([
      frame.frameGen,
      meta.display_id,
      meta.active_display_rect,
      meta.width,
      meta.height,
      meta.exclusion_epoch,
      meta.capture_pid,
      bundle,
    ]);
    const changed = !!previous && scope !== this.#scope;
    if (changed) this.clear();
    this.#pid = meta.capture_pid;
    this.#bundle = bundle;
    this.#scope = scope;
    this.#frames.push({ frame, receivedAtMs: this.monotonic() });
    this.#bytes += frame.jpeg.byteLength;
    while (
      this.#frames.length > 1 &&
      (this.#frames.length > 16 || this.#bytes > 12 * 1024 * 1024)
    ) {
      this.#bytes -= this.#frames.shift()!.frame.jpeg.byteLength;
    }
    return changed ? "changed" : "new";
  }

  contains(frame: LiveFrame): boolean {
    return this.#frames.some((entry) => entry.frame === frame);
  }

  #anchor(
    data: AxElementsData | AxInvalidatedData | AxVerifiedData,
  ): LiveFrame | undefined {
    if (
      (this.#pid !== undefined && data.target_pid !== this.#pid) ||
      (this.#bundle && data.target_bundle_id !== this.#bundle)
    )
      return;
    return this.#frames.find(
      (entry) => entry.frame.companionSeq === data.frame_seq,
    )?.frame;
  }

  invalidate(data: AxInvalidatedData): boolean {
    if (!this.#anchor(data) || data.ax_generation <= this.#generation)
      return false;
    this.#generation = data.ax_generation;
    this.#ax = undefined;
    return true;
  }

  verify(data: AxVerifiedData): boolean {
    const frame = this.#anchor(data);
    const ax = this.#ax;
    if (
      !frame ||
      !ax ||
      data.table_id !== ax.table.table_id ||
      data.target_pid !== ax.table.target_pid ||
      data.target_bundle_id !== ax.table.target_bundle_id ||
      data.scan.revision !== ax.table.scan?.revision ||
      data.scan.generation !== this.#generation ||
      data.scan.id <= this.#scanId ||
      frame.companionSeq < ax.frame.companionSeq ||
      (frame.captureMonotonicMs !== undefined &&
        data.scan.started_ms < frame.captureMonotonicMs)
    )
      return false;
    this.#scanId = data.scan.id;
    this.#ax = {
      table: ax.table,
      facts: ax.facts,
      scan: data.scan,
      frame,
      receivedWallMs: this.clock(),
      receivedAtMs: this.monotonic(),
    };
    return true;
  }

  recordAx(table: AxElementsData): boolean {
    const frame = this.#anchor(table);
    const scan = table.scan;
    if (
      !frame ||
      !scan ||
      scan.generation < this.#generation ||
      scan.id <= this.#scanId ||
      (this.#ax && this.#ax.frame.companionSeq > table.frame_seq) ||
      (frame.captureMonotonicMs !== undefined &&
        scan.started_ms < frame.captureMonotonicMs)
    )
      return false;
    this.#generation = scan.generation;
    this.#scanId = scan.id;
    this.#ax = {
      table,
      scan,
      frame,
      receivedWallMs: this.clock(),
      receivedAtMs: this.monotonic(),
    };
    return true;
  }

  /** Only advance a normal, full-sized observation inside the current scope. */
  select(frame: LiveFrame): LiveFrame {
    const entry = this.#frames.at(-1);
    const latest = entry?.frame;
    if (
      !latest ||
      !this.contains(frame) ||
      latest === frame ||
      this.monotonic() - entry.receivedAtMs > MAX_AGE_MS ||
      latest.width !== frame.width ||
      latest.height !== frame.height
    )
      return frame;
    return latest;
  }

  /** The one-shot marker may already be followed by an unmarked motion frame.
   * Keep the coordinates as evidence, never substitute the older JPEG. */
  landingFrame(
    after: LiveFrame,
    through: LiveFrame,
    startedAt: number,
  ): LiveFrame | undefined {
    if (!this.contains(after) || !this.contains(through)) return undefined;
    for (let i = this.#frames.length - 1; i >= 0; i--) {
      const f = this.#frames[i]!.frame;
      if (f.companionSeq <= after.companionSeq) break;
      if (
        f.companionSeq <= through.companionSeq &&
        f.ts >= startedAt &&
        f.pointerMarker
      )
        return f;
    }
    return undefined;
  }

  #axFor(frame: LiveFrame, afterActionMs: number): AxSnapshot | undefined {
    const ax = this.#ax;
    if (
      !ax ||
      frame.secureInput ||
      !this.contains(frame) ||
      frame.companionSeq < ax.frame.companionSeq ||
      this.monotonic() - ax.receivedAtMs > MAX_AGE_MS ||
      ax.scan.finished_ms < ax.scan.started_ms ||
      ax.table.truncated
    )
      return;
    // When video outruns AX, a frame captured during the same bounded scan
    // can use these non-actionable facts. Never transfer native handles.
    if (frame.seq !== ax.frame.seq) {
      const captured = frame.captureMonotonicMs;
      if (
        this.#pid === undefined ||
        !this.#bundle ||
        captured === undefined ||
        captured < ax.scan.started_ms ||
        captured > ax.scan.finished_ms ||
        ax.scan.finished_ms - ax.scan.started_ms > 250
      )
        return;
    }
    const receipt = this.#action?.receipt;
    // Scans and captures can both arrive ahead of the action receipt.
    // A native boundary takes precedence over host wall-clock arrival.
    const proven = receipt && capturedAfterAction(frame, receipt);
    if (proven === false) return;
    if (proven && receipt) {
      if (
        receipt.completedMonotonicMs !== undefined &&
        ax.scan.started_ms < receipt.completedMonotonicMs
      )
        return;
      if (
        receipt.settledFrameSeq &&
        ax.frame.companionSeq < receipt.settledFrameSeq
      )
        return;
    } else if (frame.ts < afterActionMs || ax.receivedWallMs <= afterActionMs)
      return;
    ax.facts ??= axFacts(ax.table.elements);
    return {
      scan: ax.scan,
      receivedAtMs: ax.receivedAtMs,
      facts: ax.facts,
    };
  }

  hint(frame: LiveFrame, afterActionMs: number): string | undefined {
    const facts = this.#axFor(frame, afterActionMs)?.facts;
    return facts?.length
      ? "[AX hints, verify visually] " + facts.join(", ")
      : undefined;
  }

  latest(): LiveFrame | undefined {
    return this.#frames.at(-1)?.frame;
  }

  /** Native time only. A late packet or a legacy wall timestamp cannot answer this query. */
  atOrBeforeCapture(nativeMs: number): LiveFrame | undefined {
    for (let i = this.#frames.length - 1; i >= 0; i--) {
      const { frame } = this.#frames[i]!;
      if (
        frame.captureMonotonicMs !== undefined &&
        frame.captureMonotonicMs <= nativeMs
      )
        return frame;
    }
    return undefined;
  }

  // The reader acknowledges a particular upload. Never transfer that receipt
  // to the latest frame or a later encode attempt after a reset.
  startVision(frame: LiveFrame): ((imageId: string) => void) | undefined {
    const entry = this.#frames.find((e) => e.frame === frame);
    if (!entry) return;
    const attempt = { startedAtMs: this.monotonic() };
    entry.vision = attempt;
    return (imageId) => {
      if (entry.vision === attempt && this.#frames.includes(entry))
        entry.vision = { ...attempt, imageId, readyAtMs: this.monotonic() };
    };
  }

  #point(frame: LiveFrame, afterActionMs = 0): ObservationPoint | undefined {
    const entry = this.#frames.find((e) => e.frame === frame);
    if (!entry) return;
    return {
      companionSeq: frame.companionSeq,
      seq: frame.seq,
      nativeCaptureMs: frame.captureMonotonicMs,
      receivedAtMs: entry.receivedAtMs,
      ax: this.#axFor(frame, afterActionMs),
      vision: entry.vision,
    };
  }

  lastModelObservation(): ModelInput | undefined {
    return this.#lastInput;
  }

  recordModelInput(
    frame: LiveFrame | undefined,
    gear: ModelInput["gear"],
    afterActionMs = 0,
  ): number | undefined {
    const point = frame && this.#point(frame, afterActionMs);
    this.#lastInput = point
      ? { id: ++this.#nextId, gear, atMs: this.monotonic(), point }
      : undefined;
    return this.#lastInput?.id;
  }

  // Freeze the pre-dispatch state separately from what the model saw. The
  // desktop may have advanced during inference. Keep only the last GUI action.
  beginAction(
    basis: LiveFrame | undefined,
    modelInputId?: number,
  ): number | undefined {
    const latest = this.latest();
    const previous = this.#action;
    // With multiple commands in one model turn, require an observation
    // between commands. Otherwise their combined effect is ambiguous.
    const independent =
      !previous ||
      (latest &&
        previous.receipt &&
        capturedAfterAction(latest, previous.receipt) === true &&
        (!previous.before ||
          latest.companionSeq > previous.before.companionSeq));
    const point =
      basis && latest && this.contains(basis) && this.select(basis) === latest
        ? this.#point(latest)
        : undefined;
    this.#action = undefined;
    if (!point || this.monotonic() - point.receivedAtMs > MAX_AGE_MS) return;
    const id = ++this.#nextId;
    this.#action = {
      id,
      before: independent ? point : undefined,
      modelInputId:
        modelInputId === this.#lastInput?.id ? modelInputId : undefined,
      dispatchedAtMs: this.monotonic(),
    };
    return id;
  }

  finishAction(id: number | undefined, result: LiveActionResult): void {
    const action = this.#action;
    if (!action || action.id !== id || action.receipt) return;
    if (!result.ok || result.preempted) {
      this.#action = undefined;
      return;
    }
    action.receipt = {
      receivedAtMs: this.monotonic(),
      completedMonotonicMs: result.completedMonotonicMs,
      settledFrameSeq: result.settledFrameSeq,
    };
  }

  lastAction(): Readonly<Action> | undefined {
    return this.#action;
  }

  beforeAction(id: number): ObservationPoint | undefined {
    const action = this.#action;
    if (action?.id !== id || !action.before || !this.#find(action.before))
      return;
    return action.before;
  }

  #find(point: ObservationPoint): LiveFrame | undefined {
    return this.#frames.find((e) => e.frame.companionSeq === point.companionSeq)
      ?.frame;
  }

  afterAction(
    id: number,
    selected = this.latest(),
  ): ObservationPoint | undefined {
    const action = this.#action;
    const before = this.beforeAction(id);
    const receipt = action?.receipt;
    if (
      !selected ||
      !before ||
      !receipt ||
      selected.companionSeq <= before.companionSeq ||
      !capturedAfterAction(selected, receipt)
    )
      return;
    if (
      (selected.captureMonotonicMs === undefined ||
        receipt.completedMonotonicMs === undefined) &&
      (receipt.settledFrameSeq ?? 0) <= before.companionSeq
    )
      return;
    const point = this.#point(selected);
    if (point && this.monotonic() - point.receivedAtMs <= MAX_AGE_MS)
      return point;
    return undefined;
  }

  #compare(
    prior: ObservationPoint,
    current: ObservationPoint,
    completedMonotonicMs?: number,
  ): ObservationDiff | undefined {
    const before = this.#find(prior);
    const after = this.#find(current);
    if (
      !before ||
      !after ||
      before.companionSeq > after.companionSeq ||
      before.width !== after.width ||
      before.height !== after.height
    )
      return;
    const comparableAx =
      this.#pid !== undefined &&
      this.#bundle &&
      prior.ax &&
      (completedMonotonicMs === undefined ||
        prior.ax.scan.finished_ms <= completedMonotonicMs);
    return compareObservations(
      before,
      after,
      comparableAx ? prior.ax : undefined,
      current.ax,
    );
  }

  /** Separate from action evidence. This interval includes time spent generating. */
  diffSinceLastObservation(
    selected = this.latest(),
  ): ObservationDiff | undefined {
    const prior = this.#lastInput?.point;
    const current = selected && this.#point(selected);
    if (prior && current) return this.#compare(prior, current);
    return undefined;
  }

  actionHint(selected: LiveFrame): string | undefined {
    const action = this.#action;
    if (!action?.before || !action.receipt) return;
    const after = this.afterAction(action.id, selected);
    if (!after || this.monotonic() - action.receipt.receivedAtMs > MAX_AGE_MS)
      return;
    const diff = this.#compare(
      action.before,
      after,
      action.receipt.completedMonotonicMs,
    );
    return diff && formatActionDiff(diff);
  }
}
