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

const EXPLICIT_BG_ZH_RE =
  /(?:在后台|放到后台|丢到后台|交给后台|后台帮我|后台去|后台运行|后台执行|后台查|后台搜|后台整理|后台打开)/;

const EXPLICIT_BG_EN_RE =
  /\b(?:in the background|run\b.{0,40}\bin background|delegate\b.{0,40}\bto (?:the )?background|background task)\b/i;

const BROWSER_HINT_RE =
  /(?:网页|浏览器|网站|网址|搜索|查一下|资料|github|docs|https?:\/\/|browser|webpage|website|tab|search the web|google)/i;

const CUA_HINT_RE =
  /(?:桌面应用|客户端|窗口|wechat|微信|飞书|钉钉|excel|word|finder|notes|备忘录|app\b|desktop app)/i;

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>）)]+/i;
const TRAILING_URL_PUNCT_RE = /[.,;:!?，。；：！？]+$/;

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
