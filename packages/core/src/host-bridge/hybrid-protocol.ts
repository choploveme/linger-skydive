export const HOST_IPC_PROTOCOL_VERSION = 2 as const;

export const HOST_IPC_FEATURES = [
  "oob_control_v1",
  "client_hello_v1",
  "global_brake_v1",
  "foreground_lease_barrier_v1",
  "delegate_background_v1",
  "background_state_v1",
  "handoff_v1",
] as const;

export type HostIpcFeature = (typeof HOST_IPC_FEATURES)[number];

export const MAX_HANDOFF_DEPTH = 1 as const;
export const MAX_HANDOFF_RECEIPTS = 64 as const;
export const MAX_BACKGROUND_TASKS = 32 as const;
export const DEFAULT_FOREGROUND_LEASE_BARRIER_TIMEOUT_MS = 600 as const;

export type HandoffEngineKind = "skydive" | "linger_cua";
export type BackgroundDelegationTier = "browser" | "cua" | "pi";
export type HandoffReason = "explicit_background" | "stuck_fallback";
export type StuckFallbackSignal =
  | "action_cycle"
  | "static_no_progress"
  | "no_effect_drag"
  | "post_roi_miss"
  | "slow_stuck"
  | "stall_budget_exhausted";
export type GlobalBrakeReason = "double_escape" | "user_stop" | "voice_stop";
export type StopSessionOrigin = "skydive" | "desktop_brake";

export interface HandoffReceiptV1 {
  readonly step: number;
  readonly actionSummary: string;
  readonly timestampMs: number;
  readonly irreversible?: boolean;
}

export interface HandoffPacketV1 {
  readonly schemaVersion: 1;
  readonly handoffId: string;
  readonly originEngine: HandoffEngineKind;
  readonly handoffDepth: number;
  readonly handoffReason?: HandoffReason;
  readonly stuckSignal?: StuckFallbackSignal;
  readonly goal: string;
  readonly targetAppOrUrl?: string;
  readonly completedReceipts: readonly HandoffReceiptV1[];
  readonly sideEffectWarning?: string;
  readonly createdAtMs: number;
}

export type HostBackgroundTaskStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "escalated";

export interface HostBackgroundTaskSummary {
  readonly handoffId?: string;
  readonly appOrDomain?: string;
  readonly status: HostBackgroundTaskStatus;
  readonly summary?: string;
}

export interface HostBackgroundStateUpdate {
  readonly activeCount: number;
  readonly summary?: string;
  readonly awaitingApprovalCount?: number;
  readonly tasks?: readonly HostBackgroundTaskSummary[];
}

export type HostBackgroundNoteKind =
  | "progress"
  | "approval_needed"
  | "completed"
  | "failed"
  | "escalation_ready";

export interface HostBackgroundNotePayload {
  readonly handoffId?: string;
  readonly kind: HostBackgroundNoteKind;
  readonly summary: string;
  readonly speak?: boolean;
  readonly packet?: HandoffPacketV1;
}

export interface HostGlobalBrakeEvent {
  readonly reason: GlobalBrakeReason;
  readonly origin: "skydive";
  readonly timestampMs: number;
  readonly activeHandoffIds: readonly string[];
}

export interface HostDelegateBackgroundTaskEvent {
  readonly requestId: string;
  readonly tier: BackgroundDelegationTier;
  readonly packet: HandoffPacketV1;
  readonly timeoutMs?: number;
}

export interface HostDelegateBackgroundResolution {
  readonly requestId: string;
  readonly ok: boolean;
  readonly accepted?: boolean;
  readonly handoffId?: string;
  readonly rejectionCode?: string;
  readonly error?: string;
  readonly output?: string;
}

export interface HostForegroundLeaseRequestEvent {
  readonly requestId: string;
  readonly mode: "drive";
  readonly reason: string;
  readonly timestampMs: number;
}

export interface HostForegroundLeaseResolution {
  readonly requestId: string;
  readonly granted: boolean;
  readonly holderId?: string;
  readonly expiresAtMs?: number;
  readonly error?: string;
}

export interface ExplicitBackgroundDelegationIntent {
  readonly tier: BackgroundDelegationTier;
  readonly goal: string;
  readonly targetAppOrUrl?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Collapses control characters, tabs, and line breaks into single spaces so
 * untrusted values cannot forge headers or escape structured single-line fields.
 */
export function sanitizeSingleLine(
  raw: unknown,
  maxLen: number,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLen);
}

const VALID_TASK_STATUSES = new Set<HostBackgroundTaskStatus>([
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "escalated",
]);

const VALID_NOTE_KINDS = new Set<HostBackgroundNoteKind>([
  "progress",
  "approval_needed",
  "completed",
  "failed",
  "escalation_ready",
]);

const VALID_STUCK_FALLBACK_SIGNALS = new Set<StuckFallbackSignal>([
  "action_cycle",
  "static_no_progress",
  "no_effect_drag",
  "post_roi_miss",
  "slow_stuck",
  "stall_budget_exhausted",
]);

export function parseHandoffPacketV1(raw: unknown): HandoffPacketV1 {
  if (!isRecord(raw)) {
    throw new Error("HandoffPacketV1 must be an object");
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(
      `Unsupported HandoffPacket schemaVersion: ${String(raw.schemaVersion)}`,
    );
  }
  const handoffId = sanitizeSingleLine(raw.handoffId, 128);
  if (!handoffId) {
    throw new Error("HandoffPacketV1 requires a non-empty handoffId");
  }
  const originEngine = raw.originEngine;
  if (originEngine !== "skydive" && originEngine !== "linger_cua") {
    throw new Error(
      `Unsupported HandoffPacketV1.originEngine: ${String(originEngine)}`,
    );
  }
  const rawDepth = raw.handoffDepth;
  if (
    typeof rawDepth !== "number" ||
    !Number.isInteger(rawDepth) ||
    rawDepth < 0 ||
    rawDepth > MAX_HANDOFF_DEPTH
  ) {
    throw new Error(
      `Invalid HandoffPacketV1.handoffDepth (must be integer 0..${String(MAX_HANDOFF_DEPTH)}): ${String(rawDepth)}`,
    );
  }
  const goal = boundedString(raw.goal, 4_000);
  if (!goal) {
    throw new Error("HandoffPacketV1 requires a non-empty goal");
  }
  const targetAppOrUrl = sanitizeSingleLine(raw.targetAppOrUrl, 1_024);
  const sideEffectWarning = sanitizeSingleLine(raw.sideEffectWarning, 2_000);
  const handoffReason: HandoffReason | undefined =
    raw.handoffReason === "explicit_background" ||
    raw.handoffReason === "stuck_fallback"
      ? raw.handoffReason
      : undefined;
  const stuckSignal: StuckFallbackSignal | undefined =
    typeof raw.stuckSignal === "string" &&
    VALID_STUCK_FALLBACK_SIGNALS.has(raw.stuckSignal as StuckFallbackSignal)
      ? (raw.stuckSignal as StuckFallbackSignal)
      : undefined;
  const createdAtMs =
    typeof raw.createdAtMs === "number" && Number.isFinite(raw.createdAtMs)
      ? Math.max(0, Math.floor(raw.createdAtMs))
      : Date.now();

  const completedReceipts: HandoffReceiptV1[] = [];
  if (raw.completedReceipts !== undefined) {
    if (!Array.isArray(raw.completedReceipts)) {
      throw new Error("HandoffPacketV1.completedReceipts must be an array");
    }
    for (const item of raw.completedReceipts.slice(0, MAX_HANDOFF_RECEIPTS)) {
      if (!isRecord(item)) continue;
      const step =
        typeof item.step === "number" &&
        Number.isInteger(item.step) &&
        item.step >= 0
          ? item.step
          : completedReceipts.length + 1;
      const actionSummary = sanitizeSingleLine(item.actionSummary, 500);
      if (!actionSummary) continue;
      const timestampMs =
        typeof item.timestampMs === "number" &&
        Number.isFinite(item.timestampMs)
          ? Math.max(0, Math.floor(item.timestampMs))
          : createdAtMs;
      completedReceipts.push({
        step,
        actionSummary,
        timestampMs,
        ...(item.irreversible === true ? { irreversible: true } : {}),
      });
    }
  }

  return {
    schemaVersion: 1,
    handoffId,
    originEngine,
    handoffDepth: rawDepth,
    ...(handoffReason ? { handoffReason } : {}),
    ...(stuckSignal ? { stuckSignal } : {}),
    goal,
    ...(targetAppOrUrl ? { targetAppOrUrl } : {}),
    completedReceipts,
    ...(sideEffectWarning ? { sideEffectWarning } : {}),
    createdAtMs,
  };
}

export function parseHostBackgroundStateUpdate(
  raw: unknown,
): HostBackgroundStateUpdate {
  if (!isRecord(raw)) {
    throw new Error("host.update_background_state params must be an object");
  }
  const hasExplicitActiveCount =
    typeof raw.activeCount === "number" &&
    Number.isFinite(raw.activeCount) &&
    raw.activeCount >= 0;
  const awaitingApprovalCount =
    typeof raw.awaitingApprovalCount === "number" &&
    Number.isFinite(raw.awaitingApprovalCount) &&
    raw.awaitingApprovalCount >= 0
      ? Math.min(100, Math.floor(raw.awaitingApprovalCount))
      : undefined;
  const summary = sanitizeSingleLine(raw.summary, 500);

  let tasks: HostBackgroundTaskSummary[] | undefined;
  let derivedActiveCount = 0;
  if (Array.isArray(raw.tasks)) {
    tasks = [];
    for (const item of raw.tasks.slice(0, MAX_BACKGROUND_TASKS)) {
      if (!isRecord(item)) continue;
      const status = item.status as HostBackgroundTaskStatus;
      if (!VALID_TASK_STATUSES.has(status)) continue;
      if (status === "running" || status === "awaiting_approval") {
        derivedActiveCount += 1;
      }
      const handoffId = sanitizeSingleLine(item.handoffId, 128);
      const appOrDomain = sanitizeSingleLine(item.appOrDomain, 256);
      const taskSummary = sanitizeSingleLine(item.summary, 300);
      tasks.push({
        ...(handoffId ? { handoffId } : {}),
        ...(appOrDomain ? { appOrDomain } : {}),
        status,
        ...(taskSummary ? { summary: taskSummary } : {}),
      });
    }
  }

  const activeCount = hasExplicitActiveCount
    ? Math.min(100, Math.floor(raw.activeCount as number))
    : Math.min(100, derivedActiveCount);

  return {
    activeCount,
    ...(summary ? { summary } : {}),
    ...(awaitingApprovalCount !== undefined ? { awaitingApprovalCount } : {}),
    ...(tasks ? { tasks } : {}),
  };
}

export function parseHostBackgroundNotePayload(
  raw: unknown,
): HostBackgroundNotePayload {
  if (!isRecord(raw)) {
    throw new Error("session.inject_background_note params must be an object");
  }
  const kind = raw.kind as HostBackgroundNoteKind;
  if (!VALID_NOTE_KINDS.has(kind)) {
    throw new Error(`Invalid background note kind: ${String(raw.kind)}`);
  }
  const summary = sanitizeSingleLine(raw.summary, 2_000);
  if (!summary) {
    throw new Error(
      "session.inject_background_note requires non-empty summary",
    );
  }
  const handoffId = sanitizeSingleLine(raw.handoffId, 128);
  const packet =
    raw.packet !== undefined ? parseHandoffPacketV1(raw.packet) : undefined;
  return {
    ...(handoffId ? { handoffId } : {}),
    kind,
    summary,
    ...(typeof raw.speak === "boolean" ? { speak: raw.speak } : {}),
    ...(packet ? { packet } : {}),
  };
}

export function formatHandoffPromptForForeground(
  packet: HandoffPacketV1,
): string {
  const lines: string[] = [
    `[Handoff Takeover handoffId=${packet.handoffId} origin=${packet.originEngine} depth=${String(packet.handoffDepth)}]`,
    `Goal: ${packet.goal}`,
  ];
  if (packet.targetAppOrUrl) {
    lines.push(`Target: ${packet.targetAppOrUrl}`);
  }
  if (packet.completedReceipts.length > 0) {
    lines.push("Completed Steps (DO NOT REPLAY ALREADY COMPLETED ACTIONS):");
    for (const receipt of packet.completedReceipts) {
      const marker = receipt.irreversible
        ? " [IRREVERSIBLE — NEVER REPLAY]"
        : "";
      lines.push(
        `  ${String(receipt.step)}. ${receipt.actionSummary}${marker}`,
      );
    }
  }
  if (packet.sideEffectWarning) {
    lines.push(`Side-Effect Warning: ${packet.sideEffectWarning}`);
  }
  lines.push(
    "Safety Rules: Observe the current screen first before acting. Never replay completed or irreversible steps. Never attempt to solve or bypass CAPTCHAs/human verification (ask the user to complete them). Complete this task in the foreground; do not re-delegate to background.",
  );
  return lines.join("\n");
}

const HARD_DENY_DELEGATION_RE =
  /\b(?:rm\s+(?:-[a-z]*(?:r[a-z]*f|f[a-z]*r)|(?:-r|--recursive)\s+(?:-f|--force)|(?:-f|--force)\s+(?:-r|--recursive))|sudo\b|mkfs\b|diskutil\s+erase|csrutil\s+disable)\b/i;

const NEGATION_OR_CANCEL_RE =
  /(?:不要|别|不用|不必|停止|取消|停掉|别再)|\b(?:don['’]?t|do not|never|avoid|cancel|abort|stop)\b/i;

const STATUS_QUERY_RE =
  /(?:怎么样了|进度|状态|在干嘛|干什么|好了没|完成了吗|跑完没)|\b(?:status|progress|what is .{0,30} doing|how is .{0,30} going|is .{0,30} done)\b/i;

const META_QUESTION_RE =
  /(?:为什么|为何|啥意思|什么意思|是什么|理解.{0,12}吗|懂.{0,12}吗|怎么用|是不是|有没有用|没有用.{0,24}吗)|\b(?:why did you|what is (?:a )?background|do you understand background|how does background|are you using browser[\s-]?use)\b/i;

const EXPLICIT_BG_ZH_RE =
  /(?:在后台|放到后台|丢到后台|交给后台|后台帮我|后台去|后台运行|后台执行|后台查|后台搜|后台整理|后台打开|后台模式|(?:用|开|开启|打开)后台(?!(?:管理|系统|页面|看板|界面|订单|数据|中心|配置|设置|网站|网址))|切到后台|切换后台|切换到后台|用\s*browser[\s-]?use)/i;

const EXPLICIT_BG_EN_RE =
  /\b(?:in the background|background mode|switch to background|run\b.{0,40}\bin background|delegate\b.{0,40}\bto (?:the )?background|use browser[\s-]?use|background task)\b/i;

const BROWSER_HINT_RE =
  /(?:网页|浏览器|网站|网址|搜索|搜一下|查一下|查资料|资料|上网|github|docs|https?:\/\/|browser|webpage|website|tab|search the web|google)/i;

const CUA_HINT_RE =
  /(?:桌面应用|客户端|窗口|wechat|微信|飞书|钉钉|excel|word|finder|notes|备忘录|app\b|desktop app)/i;

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>）)]+/i;
const TRAILING_URL_PUNCT_RE = /[.,;:!?，。；：！？]+$/;

export const STATIC_IRREVERSIBLE_SIDE_EFFECT_WARNING =
  "One or more irreversible or uncertain foreground actions already executed before handoff. Inspect live state carefully and NEVER replay completed or committing actions.";

export function isDelegationGoalSafe(rawUserText: string): boolean {
  const trimmed = rawUserText.trim();
  if (!trimmed || trimmed.length > 4_000) return false;
  return !HARD_DENY_DELEGATION_RE.test(trimmed);
}

/**
 * Deterministic pre-observation router for explicit user-requested background
 * delegation. Runs ONLY on raw user text / verified final speech transcripts
 * BEFORE screen observation (`mintedBeforeObservation: true`) so untrusted
 * pixels/OCR/AX text can NEVER authorize background execution [D1-02].
 */
export function detectExplicitBackgroundDelegationIntent(
  rawUserText: string,
): ExplicitBackgroundDelegationIntent | undefined {
  const trimmed = rawUserText.trim();
  if (!trimmed || trimmed.length > 4_000) return undefined;
  if (HARD_DENY_DELEGATION_RE.test(trimmed)) return undefined;
  if (NEGATION_OR_CANCEL_RE.test(trimmed)) return undefined;
  if (STATUS_QUERY_RE.test(trimmed)) return undefined;
  if (META_QUESTION_RE.test(trimmed)) return undefined;
  if (!EXPLICIT_BG_ZH_RE.test(trimmed) && !EXPLICIT_BG_EN_RE.test(trimmed)) {
    return undefined;
  }

  const urlMatch = URL_EXTRACT_RE.exec(trimmed);
  const cleanedUrl = urlMatch?.[0]
    ? urlMatch[0].replace(TRAILING_URL_PUNCT_RE, "")
    : undefined;
  const tier: BackgroundDelegationTier = BROWSER_HINT_RE.test(trimmed)
    ? "browser"
    : CUA_HINT_RE.test(trimmed)
      ? "cua"
      : "pi";

  return {
    tier,
    goal: trimmed,
    ...(cleanedUrl ? { targetAppOrUrl: cleanedUrl } : {}),
  };
}

export interface HostActionReceiptInput {
  readonly step: number;
  readonly verb: string;
  readonly kind: "gui" | "overlay" | "reply" | "control";
  readonly args: Readonly<Record<string, string | number | boolean | number[]>>;
  readonly ok: boolean;
  readonly preempted?: boolean;
  readonly error?: string;
  readonly timestampMs: number;
  readonly frontmostApp?: string;
  readonly verdictOutcome?: string;
  readonly verdictRule?: string;
}

export interface SanitizedHandoffReceiptsResult {
  readonly receipts: readonly HandoffReceiptV1[];
  readonly hasIrreversible: boolean;
  readonly sideEffectWarning?: string;
}

const UNCERTAIN_ACTION_ERRORS = new Set<string>([
  "effect_unknown",
  "receipt_timeout",
  "command_result_timeout",
  "type_effect_unknown",
]);

export function isUncertainActionError(error: string | undefined): boolean {
  if (!error) return false;
  return UNCERTAIN_ACTION_ERRORS.has(error.trim().toLowerCase());
}

const SAFE_KEY_TOKEN_RE = /^[a-z0-9_+.-]{1,40}$/i;
const SAFE_APP_NAME_RE = /^[\p{L}\p{N} ._+()-]{1,48}$/u;
const SAFE_WINDOW_SUBVERB_RE = /^(?:snap|scale|nudge|rect)$/i;
const IRREVERSIBLE_HOTKEY_RE =
  /^(?:(?:cmd|ctrl)\+(?:return|enter)|cmd\+shift\+d|(?:cmd|shift)\+(?:delete|backspace|forwarddelete))$/i;
const NON_IRREVERSIBLE_TIMEOUT_VERBS = new Set<string>([
  "open_app",
  "open_url",
  "scroll",
  "window",
]);

/**
 * Strips credentials, paths, query strings, and fragments from a URL, leaving
 * only `origin` (`scheme://host[:port]`) so VLM-emitted URL path tokens or
 * prompt-injected path segments can never cross the `[D1-02]` boundary.
 */
export function sanitizeReceiptUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    if (!parsed.origin || parsed.origin === "null") {
      return undefined;
    }
    return parsed.origin.slice(0, 128);
  } catch {
    return undefined;
  }
}

function finiteInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(value)
    : undefined;
}

function isIrreversibleReceiptInput(entry: HostActionReceiptInput): boolean {
  const verb = entry.verb.trim().toLowerCase();
  if (
    isUncertainActionError(entry.error) &&
    !NON_IRREVERSIBLE_TIMEOUT_VERBS.has(verb)
  ) {
    return true;
  }
  if (
    entry.verdictOutcome === "confirm" ||
    entry.verdictRule === "rule3_always_confirm"
  ) {
    return true;
  }
  if (verb === "hotkey" || verb === "press") {
    const rawKey = String(entry.args.keys ?? entry.args.key ?? "")
      .trim()
      .toLowerCase();
    if (IRREVERSIBLE_HOTKEY_RE.test(rawKey)) {
      return true;
    }
  }
  return false;
}

function formatSanitizedActionSummary(
  entry: HostActionReceiptInput,
): string | undefined {
  const verb = entry.verb.trim().toLowerCase();
  let base: string | undefined;
  switch (verb) {
    case "click":
    case "double_click":
    case "right_click":
    case "mouse_down":
    case "mouse_up": {
      const x = finiteInt(entry.args.x);
      const y = finiteInt(entry.args.y);
      base =
        x !== undefined && y !== undefined
          ? `${verb} (${String(x)}, ${String(y)})`
          : verb;
      break;
    }
    case "drag": {
      const x1 = finiteInt(entry.args.x1);
      const y1 = finiteInt(entry.args.y1);
      const x2 = finiteInt(entry.args.x2);
      const y2 = finiteInt(entry.args.y2);
      base =
        x1 !== undefined &&
        y1 !== undefined &&
        x2 !== undefined &&
        y2 !== undefined
          ? `drag (${String(x1)}, ${String(y1)}) -> (${String(x2)}, ${String(y2)})`
          : "drag";
      break;
    }
    case "scroll": {
      const dy = finiteInt(entry.args.dy);
      const dx = finiteInt(entry.args.dx);
      base =
        dy !== undefined
          ? `scroll dy=${String(dy)}${dx ? ` dx=${String(dx)}` : ""}`
          : "scroll";
      break;
    }
    case "type": {
      // [D1-02] Never embed raw typed text (prevents prompt injection and credential leaks).
      const charCount =
        typeof entry.args.text === "string" ? entry.args.text.length : 0;
      base = `typed text (${String(charCount)} chars)`;
      break;
    }
    case "press":
    case "hotkey":
    case "hold_key":
    case "key_down":
    case "key_up": {
      const rawKey = String(entry.args.keys ?? entry.args.key ?? "").trim();
      const safeKey = SAFE_KEY_TOKEN_RE.test(rawKey)
        ? rawKey.toLowerCase()
        : "(redacted-key)";
      base = `${verb} ${safeKey}`;
      break;
    }
    case "open_app": {
      // [D1-02] Never echo unverified VLM-authored app strings on failed/timed-out launches.
      if (!entry.ok) {
        base = "open_app (unverified)";
        break;
      }
      const rawApp = sanitizeSingleLine(
        entry.args.app ?? entry.args.name ?? entry.args.target,
        48,
      );
      const safeApp = rawApp && SAFE_APP_NAME_RE.test(rawApp) ? rawApp : undefined;
      base = safeApp ? `open_app ${safeApp}` : "open_app (redacted-app)";
      break;
    }
    case "open_url": {
      const rawUrl = String(entry.args.url ?? entry.args.target ?? "");
      const safeUrl = sanitizeReceiptUrl(rawUrl);
      base = `open_url ${safeUrl ?? "(redacted-url)"}`;
      break;
    }
    case "window": {
      const rawSub = String(
        entry.args.op ?? entry.args.subverb ?? entry.args.action ?? "",
      );
      const safeSub = SAFE_WINDOW_SUBVERB_RE.test(rawSub)
        ? rawSub.toLowerCase()
        : "adjust";
      base = `window ${safeSub}`;
      break;
    }
    case "stroke":
    case "circle":
    case "ellipse": {
      base = `canvas ${verb}`;
      break;
    }
    default:
      return undefined;
  }

  const app = sanitizeSingleLine(entry.frontmostApp, 64);
  const uncertain =
    entry.error !== undefined &&
    UNCERTAIN_ACTION_ERRORS.has(entry.error.trim().toLowerCase());
  const parts = [base];
  if (app) parts.push(`in ${app}`);
  if (uncertain) parts.push("[uncertain outcome]");
  return sanitizeSingleLine(parts.join(" "), 200);
}

/**
 * Deterministically builds `[D1-02]`-sanitized `HandoffReceiptV1[]` strictly
 * from host-verified GUI execution records (never VLM prose or raw typed text).
 */
export function buildSanitizedHandoffReceipts(
  entries: readonly HostActionReceiptInput[],
  maxReceipts = 32,
): SanitizedHandoffReceiptsResult {
  const cap = Math.max(
    1,
    Math.min(MAX_HANDOFF_RECEIPTS, Math.floor(maxReceipts)),
  );
  const built: HandoffReceiptV1[] = [];

  for (const entry of entries) {
    if (entry.kind !== "gui" || entry.preempted === true) continue;
    const isUncertain =
      entry.error !== undefined &&
      UNCERTAIN_ACTION_ERRORS.has(entry.error.trim().toLowerCase());
    if (!entry.ok && !isUncertain) continue;
    const summary = formatSanitizedActionSummary(entry);
    if (!summary) continue;
    const irreversible = isIrreversibleReceiptInput(entry);
    built.push({
      step:
        Number.isInteger(entry.step) && entry.step >= 0
          ? entry.step
          : built.length + 1,
      actionSummary: summary,
      timestampMs: Number.isFinite(entry.timestampMs)
        ? Math.max(0, Math.floor(entry.timestampMs))
        : 0,
      ...(irreversible ? { irreversible: true } : {}),
    });
  }

  let finalReceipts = built;
  if (built.length > cap) {
    // Preserve earlier irreversible receipts alongside the newest tail so
    // non-replay safety warnings are never lost on long 50-100+ step runs.
    const irreversibleHead = built
      .slice(0, built.length - cap)
      .filter((r) => r.irreversible === true);
    const keepHead = irreversibleHead.slice(-Math.min(8, Math.floor(cap / 2)));
    const tailSlots = Math.max(1, cap - keepHead.length);
    finalReceipts = [...keepHead, ...built.slice(-tailSlots)];
  }

  const hasIrreversible = finalReceipts.some((r) => r.irreversible === true);
  return {
    receipts: finalReceipts,
    hasIrreversible,
    ...(hasIrreversible
      ? { sideEffectWarning: STATIC_IRREVERSIBLE_SIDE_EFFECT_WARNING }
      : {}),
  };
}

const KNOWN_BROWSER_BUNDLE_IDS = new Set<string>([
  "com.google.chrome",
  "com.google.chrome.beta",
  "com.google.chrome.canary",
  "org.chromium.chromium",
  "com.apple.safari",
  "com.apple.safaritechnologypreview",
  "com.microsoft.edgemac",
  "com.microsoft.edgemac.beta",
  "com.brave.browser",
  "company.thebrowser.browser",
  "company.thebrowser.dia",
  "org.mozilla.firefox",
  "org.mozilla.firefoxdeveloperedition",
  "com.operasoftware.opera",
  "com.vivaldi.vivaldi",
  "com.kagi.kagimacos",
  "app.zen-browser.zen",
]);

const KNOWN_BROWSER_APP_NAME_RE =
  /^(?:google chrome(?: beta| canary)?|chromium|safari(?: technology preview)?|microsoft edge|brave browser|arc|dia|firefox|opera|vivaldi|orion|zen browser|chrome\.exe|msedge\.exe|firefox\.exe|brave\.exe)$/i;

export function isKnownBrowserSurface(info: {
  readonly frontmostBundleId?: string;
  readonly frontmostApp?: string;
}): boolean {
  const bundle = info.frontmostBundleId?.trim().toLowerCase();
  if (bundle && KNOWN_BROWSER_BUNDLE_IDS.has(bundle)) return true;
  const app = info.frontmostApp?.trim();
  if (app && KNOWN_BROWSER_APP_NAME_RE.test(app)) return true;
  return false;
}

export interface StuckFallbackRoute {
  readonly tier: "browser" | "cua";
  readonly targetAppOrUrl?: string;
}

/**
 * Truthful frontmost-surface routing for `stuck_fallback`:
 * - Routes to isolated `tier: "browser"` ONLY when frontmost is a browser AND
 *   the trusted original user goal carries a direct `http(s)://` URL AND zero
 *   stateful in-page browser mutations have already executed.
 * - Routes to `tier: "cua"` for native desktop apps AND live authenticated /
 *   mid-form browser windows so Linger CUA attaches to the active window and
 *   preserves login cookies & unsaved DOM state.
 */
export function classifyStuckFallbackRoute(input: {
  readonly trustedGoal: string;
  readonly frontmostBundleId?: string;
  readonly frontmostApp?: string;
  readonly hasStatefulBrowserMutations: boolean;
}): StuckFallbackRoute {
  const isBrowser = isKnownBrowserSurface({
    ...(input.frontmostBundleId
      ? { frontmostBundleId: input.frontmostBundleId }
      : {}),
    ...(input.frontmostApp ? { frontmostApp: input.frontmostApp } : {}),
  });

  if (isBrowser && !input.hasStatefulBrowserMutations) {
    const urlMatch = URL_EXTRACT_RE.exec(input.trustedGoal);
    const rawUrl = urlMatch?.[0]?.replace(TRAILING_URL_PUNCT_RE, "");
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return {
            tier: "browser",
            targetAppOrUrl: sanitizeSingleLine(rawUrl, 1_024),
          };
        }
      } catch {
        // Fall through to live-window CUA route.
      }
    }
  }

  const targetApp = sanitizeSingleLine(
    input.frontmostApp ?? input.frontmostBundleId,
    256,
  );
  return {
    tier: "cua",
    ...(targetApp ? { targetAppOrUrl: targetApp } : {}),
  };
}
