import type { LiveActionResult, LiveClock, LiveFrame } from "./types.js";

/** Preserve deterministic clocks supplied by tests and replay. */
export function hostMonotonicClock(clock: LiveClock = Date.now): LiveClock {
  return clock === Date.now ? () => performance.now() : clock;
}

export type ActionBoundary = Pick<
  LiveActionResult,
  "completedMonotonicMs" | "settledFrameSeq"
>;

/** True only with native evidence. Undefined lets legacy peers use a host
 * fallback for display, never for an action-relative change claim. */
export function capturedAfterAction(
  frame: LiveFrame,
  { completedMonotonicMs, settledFrameSeq }: ActionBoundary,
): boolean | undefined {
  const settled = settledFrameSeq !== undefined && settledFrameSeq > 0;
  if (settled && frame.companionSeq < settledFrameSeq) return false;
  if (
    completedMonotonicMs !== undefined &&
    frame.captureMonotonicMs !== undefined
  )
    return frame.captureMonotonicMs >= completedMonotonicMs;
  if (settled) return true;
  return completedMonotonicMs === undefined ? undefined : false;
}
