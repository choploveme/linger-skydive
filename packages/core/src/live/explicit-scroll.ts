import type { ResolvedCoordinateSpace } from "../display/composition.js";
import { getStrippedSecureIndices } from "../protocol/codec.js";
import type { AxElementsData, MediaFrameMetaData } from "../protocol/types.js";
import { scrollProbe } from "./frames.js";
import { parseLiveCommand } from "./grammar.js";
import type { LiveFrame } from "./types.js";

type Rect = MediaFrameMetaData["active_display_rect"];

// Match the whole final. Repeating a direction for emphasis is one gesture.
// Explicit counts, destinations, questions, compound goals and edits stay in Fast.
function direction(goal: string) {
  if (goal.length > 72 || /[\r\n]/u.test(goal)) return;
  const text = goal
    .normalize("NFKC")
    .trim()
    .replace(/[。.!]$/u, "")
    .trim();
  const zh =
    /^(?:请|帮我)?(?:再)?((?:往|向)?([上下左右])(?:滑动?|滚动?)(?:一点点?|一下)?)(?:[, ]*\1){0,2}$/u.exec(
      text,
    );
  const en =
    /^(?:please )?scroll (up|down|left|right)(?: a bit| a little)?$/iu.exec(
      text,
    );
  return zh
    ? (["up", "down", "left", "right"] as const)["上下左右".indexOf(zh[2]!)]
    : en?.[1]?.toLowerCase();
}

function inside([x, y, w, h]: Rect, [l, t, width, height]: Rect) {
  return (
    w > 0 &&
    h > 0 &&
    x >= l &&
    y >= t &&
    x + w <= l + width &&
    y + h <= t + height
  );
}

function viewport(meta: MediaFrameMetaData, ax: AxElementsData) {
  if (
    meta.secure_input ||
    meta.resume_ready === false ||
    meta.roi_native_1x ||
    meta.roi_rect ||
    !meta.capture_pid ||
    meta.capture_pid <= 1 ||
    meta.capture_pid !== ax.target_pid ||
    !meta.frontmost_bundle_id ||
    meta.frontmost_bundle_id !== ax.target_bundle_id ||
    (meta.capture_bundle_id &&
      meta.capture_bundle_id !== ax.target_bundle_id) ||
    ax.truncated ||
    getStrippedSecureIndices(ax).size ||
    ax.elements.some((e) => e.in_dialog || e.is_focused_editable)
  )
    return;
  const windows = ax.elements.filter((e) => e.role === "AXWindow");
  const panes = ax.elements.filter(
    (e) => e.role === "AXWebArea" || e.role === "AXScrollArea",
  );
  const win = windows[0],
    pane = panes[0];
  if (
    windows.length !== 1 ||
    panes.length !== 1 ||
    !win?.window_id ||
    !pane ||
    pane.enabled === false ||
    win.enabled === false ||
    pane.window_id !== win.window_id ||
    !inside(pane.bounds, win.bounds) ||
    !inside(pane.bounds, meta.active_display_rect)
  )
    return;
  return { win, pane };
}

// Scroll under the current pointer only. Never start AX look-up, OCR or a
// fresh-frame wait on a miss. Old AX snapshots cannot authorize dispatch.
export function planExplicitScroll(
  goal: string,
  frame: LiveFrame,
  meta: MediaFrameMetaData,
  ax: AxElementsData,
  space: ResolvedCoordinateSpace,
) {
  const axis = direction(goal);
  const display = meta.active_display_rect;
  if (
    !axis ||
    frame.secureInput ||
    frame.companionSeq !== meta.seq ||
    frame.frameGen !== meta.frame_gen ||
    ax.frame_seq !== meta.seq ||
    frame.activeDisplayId !== meta.display_id ||
    !frame.activeDisplayRect ||
    display.some((v, i) => v !== frame.activeDisplayRect![i])
  )
    return;
  const target = viewport(meta, ax);
  if (!target) return;
  const { win, pane } = target;
  const { x, y } = meta.cursor;
  // Include a margin for coordinate rounding at the display edge.
  const spot = [x - 5, y - 5, 10, 10] as const;
  if (
    !inside(spot, pane.bounds) ||
    ax.elements.some(
      (e) =>
        /^AX(?:Slider|Toolbar|ComboBox|SearchField|TextField|TextArea|Incrementor|PopUpButton|ScrollBar|Menu)$/u.test(
          e.role,
        ) && inside([x, y, 1, 1], e.bounds),
    )
  )
    return;

  const [left, top, width, height] = display;
  const nx = Math.round(
    ((x - left) / width) * (space === "norm1000" ? 1000 : frame.width),
  );
  const ny = Math.round(
    ((y - top) / height) * (space === "norm1000" ? 1000 : frame.height),
  );
  const horizontal = axis === "left" || axis === "right";
  const distance = Math.round(pane.bounds[horizontal ? 2 : 3] / 4);
  if (distance <= 20) return; // The companion treats smaller magnitudes as notches.
  const delta = axis === "left" || axis === "up" ? -distance : distance;
  const command = parseLiveCommand(
    ["scroll", nx, ny, horizontal ? delta : 0, horizontal ? 0 : delta].join(
      " ",
    ),
  );

  if (!command) return;
  const moved = scrollProbe(frame, pane.bounds, horizontal, Math.sign(delta));
  if (!moved) return;
  return {
    command,
    verified(after: LiveFrame, next: MediaFrameMetaData, live: AxElementsData) {
      // Native may omit duplicate AX after scrolling. Never attribute a
      // change to another pane, window, application or capture epoch.
      const current = viewport(next, live);
      return (
        !!current &&
        live.frame_seq >= ax.frame_seq &&
        live.frame_seq <= next.seq &&
        current.win.window_id === win.window_id &&
        current.pane.role === pane.role &&
        current.win.bounds.every((v, i) => v === win.bounds[i]) &&
        current.pane.bounds.every((v, i) => v === pane.bounds[i]) &&
        !after.secureInput &&
        next.seq === after.companionSeq &&
        next.display_id === meta.display_id &&
        next.frame_gen === meta.frame_gen &&
        next.capture_pid === meta.capture_pid &&
        next.frontmost_bundle_id === meta.frontmost_bundle_id &&
        next.capture_bundle_id === meta.capture_bundle_id &&
        next.exclusion_epoch === meta.exclusion_epoch &&
        next.interruption_revision === meta.interruption_revision &&
        next.active_display_rect.every((v, i) => v === display[i]) &&
        moved(after)
      );
    },
  };
}
