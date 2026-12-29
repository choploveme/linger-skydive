import type { ResolvedCoordinateSpace } from "../display/composition.js";
import { getStrippedSecureIndices } from "../protocol/codec.js";
import type { AxElementsData, MediaFrameMetaData } from "../protocol/types.js";
import { scrollProbe } from "./frames.js";
import { parseLiveCommand } from "./grammar.js";
import type { LiveFrame } from "./types.js";

type Rect = MediaFrameMetaData["active_display_rect"];

// Match the whole final. Repeating a direction for emphasis is one gesture.
// Explicit counts, destinations, questions, compound goals and edits stay in Fast.
export function explicitScrollDirection(goal: string) {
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

export function sameScrollSurface(
  a: MediaFrameMetaData,
  b: MediaFrameMetaData,
) {
  return (
    a.seq < b.seq &&
    !a.secure_input &&
    !b.secure_input &&
    a.resume_ready !== false &&
    b.resume_ready !== false &&
    !b.roi_rect &&
    !b.roi_native_1x &&
    a.frame_gen === b.frame_gen &&
    a.display_id === b.display_id &&
    a.capture_pid === b.capture_pid &&
    a.capture_bundle_id === b.capture_bundle_id &&
    a.frontmost_bundle_id === b.frontmost_bundle_id &&
    a.exclusion_epoch === b.exclusion_epoch &&
    a.interruption_revision === b.interruption_revision &&
    a.active_display_rect.every((v, i) => v === b.active_display_rect[i])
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
// fresh-frame wait on a miss. An older table needs a native scan for this frame.
export function planExplicitScroll(
  goal: string,
  frame: LiveFrame,
  meta: MediaFrameMetaData,
  ax: AxElementsData,
  space: ResolvedCoordinateSpace,
) {
  const axis = explicitScrollDirection(goal);
  const display = meta.active_display_rect;
  if (
    !axis ||
    ax.truncated ||
    frame.secureInput ||
    frame.companionSeq !== meta.seq ||
    frame.frameGen !== meta.frame_gen ||
    ax.frame_seq > meta.seq ||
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
  const moved = scrollProbe(frame, pane.bounds, horizontal, delta);
  const offset = horizontal ? "scroll_x" : "scroll_y";
  const position = pane[offset];
  if (!moved && position === undefined) return;
  return {
    command,
    verified(
      after: LiveFrame,
      next: MediaFrameMetaData,
      live: AxElementsData,
      confirmed: boolean,
    ) {
      // A truncated table cannot authorize a gesture. After dispatch it can
      // still corroborate the *known* window and pane on this exact frame.
      // A missing target is never sufficient, even if the image moved.
      if (live.truncated && live.frame_seq !== next.seq) return false;
      const current = viewport(next, live);
      if (
        !current ||
        !sameScrollSurface(meta, next) ||
        after.secureInput ||
        after.companionSeq !== next.seq ||
        after.frameGen !== next.frame_gen ||
        after.activeDisplayId !== next.display_id ||
        live.frame_seq < ax.frame_seq ||
        live.frame_seq > next.seq ||
        current.win.window_id !== win.window_id ||
        current.pane.role !== pane.role ||
        current.pane.ax_identifier !== pane.ax_identifier ||
        current.win.bounds.some((v, i) => v !== win.bounds[i]) ||
        current.pane.bounds.some((v, i) => v !== pane.bounds[i])
      )
        return false;

      // Only a post-action reading can prove the effect. An unchanged or
      // opposite scroll bar must not be overruled by unrelated animations.
      const end = current.pane[offset];
      if (confirmed && position !== undefined && end !== undefined) {
        return (end - position) * Math.sign(delta) > 1e-6;
      }
      return moved?.(after) ?? false;
    },
  };
}
