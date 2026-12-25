import { getStrippedSecureIndices } from "../protocol/codec.js";
import type {
  AxElementEntry,
  AxElementsData,
  MediaFrameMetaData,
} from "../protocol/types.js";
import {
  isSensitiveOperation,
  type SafetyVerdict,
} from "../safety/safety-gate.js";
import type { LiveFrame } from "./types.js";

type Rect = AxElementEntry["bounds"];

function inside([x, y, w, h]: Rect, [l, t, width, height]: Rect): boolean {
  return (
    w > 0 &&
    h > 0 &&
    x >= l &&
    y >= t &&
    x + w <= l + width &&
    y + h <= t + height
  );
}

const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();

// Only standalone, literal activation. No fuzzy match, alias expansion or splitting
// of user text. The click must satisfy the entire request.
export function exactTabLabel(goal: string): string | undefined {
  const name =
    /^(?:(?:(?:呃|嗯)[,，]\s*)?(?:请|帮我|请帮我)?(?:点击|点一下|选择|切换到|打开(?:页面|窗口)上的)|(?:click|select|switch to)\s+)\s*([\p{L}\p{N}][\p{L}\p{N} _-]{0,47})[。.!！]?$/iu
      .exec(normalize(goal))?.[1]
      ?.trim();
  if (
    !name ||
    isSensitiveOperation(name) ||
    /然后|接着|同时|再点|并|之后|取消|删除|支付|购买|转账|退出|重置|清空|提交|发送|确认|卸载|\b(?:and|then|or|cancel|delete|buy|pay|submit|confirm|erase|reset|remove|install|quit|send|sign out|log out)\b/u.test(
      name,
    )
  )
    return;
  return name;
}

// The executor has already sanitized this snapshot. Check uniqueness on its
// full element list, before ranking, viewport clipping, or the 51-slot cap.
export function exactTab(
  name: string,
  frame: LiveFrame,
  meta: MediaFrameMetaData,
  ax: AxElementsData,
): AxElementEntry | undefined {
  const rect = meta.active_display_rect;
  if (
    frame.secureInput ||
    meta.secure_input ||
    meta.roi_rect ||
    meta.roi_native_1x ||
    meta.resume_ready === false ||
    ax.truncated !== false ||
    !ax.table_id ||
    ax.table_id === "latest" ||
    getStrippedSecureIndices(ax).size ||
    frame.companionSeq !== meta.seq ||
    frame.frameGen !== meta.frame_gen ||
    ax.frame_seq !== meta.seq ||
    !(ax.target_pid > 0) ||
    ax.target_pid !== meta.capture_pid ||
    !ax.target_bundle_id ||
    ax.target_bundle_id !== meta.frontmost_bundle_id ||
    (meta.capture_bundle_id !== undefined &&
      ax.target_bundle_id !== meta.capture_bundle_id) ||
    frame.activeDisplayId !== meta.display_id ||
    !frame.activeDisplayRect?.every((v, i) => v === rect[i]) ||
    !meta.displays.some(
      (d) =>
        d.display_id === meta.display_id &&
        d.is_active &&
        d.rect?.every((v, i) => v === rect[i]),
    )
  )
    return;
  let win: AxElementEntry | undefined, tab: AxElementEntry | undefined;
  for (const el of ax.elements) {
    if (
      el.in_dialog ||
      el.role === "AXSheet" ||
      el.role === "AXDialog" ||
      el.role === "AXPopover" ||
      el.role === "AXMenu"
    )
      return;
    if (el.role === "AXWindow") {
      if (win) return;
      win = el;
    } else if (normalize(el.name) === name) {
      if (tab || el.role !== "AXTab") return;
      tab = el;
    }
  }
  if (
    !win?.window_id ||
    win.window_id <= 0 ||
    !tab ||
    tab.window_id !== win.window_id ||
    !inside(tab.bounds, win.bounds) ||
    !inside(tab.bounds, rect) ||
    tab.enabled !== true ||
    tab.is_default ||
    tab.is_cancel ||
    !tab.actions.includes("AXPress") ||
    !["0", "1", "false", "true"].includes(tab.value ?? "")
  )
    return;
  // A local choice cannot guess which actionable surface wins a hit test.
  const [left, top, width, height] = tab.bounds;
  const cx = left + width / 2,
    cy = top + height / 2;
  for (const el of ax.elements) {
    if (el === tab) continue;
    if (el.n === tab.n) return;
    if (el === win) continue;
    const [x, y, w, h] = el.bounds;
    if (
      (el.actions.length || el.role === "AXButton" || el.role === "AXTab") &&
      cx >= x &&
      cy >= y &&
      cx <= x + w &&
      cy <= y + h
    )
      return;
  }
  return tab;
}

// The heuristic scores ordinary clicks as standard interactions (2/4).
// Never substitute a numeric threshold for the gate's classification.
export function permitsTab(verdict: SafetyVerdict | undefined): boolean {
  return (
    verdict?.outcome === "allow" &&
    (verdict.riskClass === "PROVABLY_SAFE_READONLY" ||
      (verdict.riskClass === "INTERACTIVE_STANDARD" &&
        verdict.reason === "standard_ui_interaction"))
  );
}
