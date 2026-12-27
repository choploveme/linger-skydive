import type {
  AxElementsData,
  AxInvalidatedData,
  AxVerifiedData,
  MediaFrameMetaData,
} from "../protocol/types.js";
import type { LiveFrame } from "./types.js";

/** Only references to admitted live frames, never a second JPEG/AX transport. */
export class ObservationStore {
  #frames: LiveFrame[] = [];
  #bytes = 0;
  #scope = "";
  #pid: number | undefined;
  #bundle: string | undefined;
  #generation = 0;
  #scanId = 0;
  #ax:
    | {
        table: AxElementsData;
        scan: AxVerifiedData["scan"];
        received: number;
        frame: LiveFrame;
      }
    | undefined;

  constructor(private readonly clock: () => number = Date.now) {}

  clear(): void {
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
    const previous = this.#frames.at(-1);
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
    this.#frames.push(frame);
    this.#bytes += frame.jpeg.byteLength;
    while (
      this.#frames.length > 1 &&
      (this.#frames.length > 16 || this.#bytes > 12 * 1024 * 1024)
    ) {
      this.#bytes -= this.#frames.shift()!.jpeg.byteLength;
    }
    return changed ? "changed" : "new";
  }

  contains(frame: LiveFrame): boolean {
    return this.#frames.includes(frame);
  }

  #anchor(
    data: AxElementsData | AxInvalidatedData | AxVerifiedData,
  ): LiveFrame | undefined {
    if (
      (this.#pid !== undefined && data.target_pid !== this.#pid) ||
      (this.#bundle && data.target_bundle_id !== this.#bundle)
    )
      return;
    return this.#frames.find((f) => f.companionSeq === data.frame_seq);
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
      scan: data.scan,
      frame,
      received: this.clock(),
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
      (this.#ax && this.#ax.table.frame_seq > table.frame_seq) ||
      (frame.captureMonotonicMs !== undefined &&
        scan.started_ms < frame.captureMonotonicMs)
    )
      return false;
    this.#generation = scan.generation;
    this.#scanId = scan.id;
    this.#ax = { table, scan, frame, received: this.clock() };
    return true;
  }

  /** Only advance a normal, full-sized observation inside the current scope. */
  select(frame: LiveFrame): LiveFrame {
    const latest = this.#frames.at(-1);
    if (
      !latest ||
      !this.#frames.includes(frame) ||
      latest === frame ||
      this.clock() - latest.ts > 1500 ||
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
      const f = this.#frames[i]!;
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

  // No AX names, values, ids, bounds, or selected text enter the prompt.
  // Use a self-contained state summary so eviction cannot orphan a delta.
  hint(frame: LiveFrame, afterActionMs: number): string | undefined {
    const ax = this.#ax;
    if (
      !ax ||
      frame.secureInput ||
      !this.#frames.includes(frame) ||
      frame.ts < afterActionMs ||
      frame.companionSeq < ax.frame.companionSeq ||
      ax.received <= afterActionMs ||
      this.clock() - ax.received > 1500 ||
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
    const elements = ax.table.elements;
    const facts: string[] = [];
    if (elements.some((e) => e.is_focused_editable))
      facts.push("editable focused");
    if (
      elements.some(
        (e) => e.in_dialog || e.role === "AXSheet" || e.role === "AXDialog",
      )
    )
      facts.push("dialog open");
    if (elements.some((e) => e.role === "AXMenuItem"))
      facts.push("menu items present");
    if (elements.some((e) => e.is_default && e.enabled !== false))
      facts.push("default button enabled");
    if (
      elements.some(
        (e) => e.role === "AXScrollArea" && e.scroll_y !== undefined,
      )
    )
      facts.push("vertical scroll area");
    return facts.length
      ? "[AX hints, verify visually] " + facts.join(", ")
      : undefined;
  }
}
