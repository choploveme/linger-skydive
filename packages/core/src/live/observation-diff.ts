import type { AxElementsData } from "../protocol/types.js";
import { computeFrameLumaDiffRatio, getCachedLumaGrid } from "./frames.js";
import type { LiveFrame } from "./types.js";

// Closed vocabulary only. Absence means "not observed in this scan", never
// proof of a click, submission, or a particular control's identity.
const predicates = {
  "editable focused": (e) => e.is_focused_editable,
  "dialog open": (e) =>
    e.in_dialog || e.role === "AXSheet" || e.role === "AXDialog",
  "menu items present": (e) => e.role === "AXMenuItem",
  "default button enabled": (e) => e.is_default && e.enabled !== false,
  "vertical scroll area": (e) =>
    e.role === "AXScrollArea" && e.scroll_y !== undefined,
} satisfies Record<
  string,
  (element: AxElementsData["elements"][number]) => boolean | undefined
>;
type Fact = keyof typeof predicates;
const facts = Object.keys(predicates) as Fact[];

export interface AxSnapshot {
  readonly scan: NonNullable<AxElementsData["scan"]>;
  readonly receivedAtMs: number;
  readonly facts: readonly Fact[];
}

export function axFacts(elements: AxElementsData["elements"]): Fact[] {
  return facts.filter((fact) => elements.some(predicates[fact]));
}

export interface ObservationDiff {
  readonly visualRatio?: number;
  readonly appeared: readonly Fact[];
  readonly disappeared: readonly Fact[];
}

export function compareObservations(
  before: LiveFrame,
  after: LiveFrame,
  prior?: AxSnapshot,
  current?: AxSnapshot,
): ObservationDiff {
  // Never decode a JPEG or wait for AX to construct a prompt.
  const visualRatio =
    before.seq === after.seq
      ? 0
      : getCachedLumaGrid(before.jpeg) && getCachedLumaGrid(after.jpeg)
        ? computeFrameLumaDiffRatio(before, after, {
            excludePoints: [before.pointerMarker, after.pointerMarker],
          })
        : undefined;
  const comparable =
    prior &&
    current &&
    current.scan.id > prior.scan.id &&
    current.scan.started_ms >= prior.scan.finished_ms;
  return {
    visualRatio,
    appeared: comparable
      ? current.facts.filter((f) => !prior.facts.includes(f))
      : [],
    disappeared: comparable
      ? prior.facts.filter((f) => !current.facts.includes(f))
      : [],
  };
}

export function formatActionDiff(diff: ObservationDiff): string | undefined {
  const notes: string[] = [];
  if (diff.visualRatio !== undefined) {
    notes.push(
      diff.visualRatio === 0
        ? "no sampled visual change"
        : "changed grid cells " + (100 * diff.visualRatio).toFixed(2) + "%",
    );
  }
  if (diff.appeared.length)
    notes.push("AX added [" + diff.appeared.join(", ") + "]");
  if (diff.disappeared.length)
    notes.push("AX removed [" + diff.disappeared.join(", ") + "]");
  return notes.length
    ? "Since the last GUI action: " +
        notes.join(" / ") +
        ". Verify the goal visually. Changes alone do not confirm success."
    : undefined;
}
