import type { LiveSlowDecision, LocationIssue } from "./types.js";

/** A conservative check on what evidence can close a direct user request.
 * Never infer permission from a model summary, a cropped prompt or a label. */
export type GoalRequirement =
  | "read_only"
  | "click"
  | "operation"
  | "conditional"
  | "other";

const CLICK =
  /\b(?:click(?:ing)?|tap)\b|点击|双击|单击|右键|点一下|点开|点选|帮我点|才点|^(?:请|麻烦)?点(?:下|这个|那个|[A-Za-z]|[\p{Script=Han}]{1,20}(?:按钮|图标|链接)|[\p{Script=Han}]{2,8}[。！!]?$)/iu;
const NO_CLICK =
  /\b(?:(?:do\s+not|don['’]t|never|without|avoid|no)\s+(?:\w+[\s-]+){0,2}(?:click(?:ing|s)?|tap(?:ping)?|press(?:ing)?|interact|operate)|read[ -]only)\b|(?:不要|不许|禁止|不准|不能|不用|无需|别|切勿|不可|勿|不)(?:再|去|直接|帮我|实际|进行|任何|用鼠标){0,3}(?:点|双击|单击|右键|按|操作|执行)|只读/iu;
// A restriction on alternatives leaves the original conditional action
// intact. It cannot grant permission by itself or cancel a later veto.
const OTHER_TARGET_VETO =
  /\b(?:do\s+not|don['’]t|never)\s+(?:click|tap)\s+(?:(?:any|the)\s+)?(?:others?|another|anything else)\b|(?:不要|不许|禁止|别|勿)点(?:击)?(?:其他|其它|别的)/giu;
const READ_ONLY_QUERY_INTENT_RE =
  /(?:只|只需|仅|仅仅)(?:告诉我|说明|查看|检查|确认|回答|报告|回复|标出|指出|看一眼|看看)|^\s*(?:请)?(?:帮我)?(?:告诉我|查看|查一下|看看|确认一下|检查一下|问一下)|^\s*(?:tell\s+me\s+(?:only|where|what|if|whether)|just\s+(?:tell|show|check|report|answer|look)|only\s+(?:tell|check|report|answer|inspect|show)|check\s+(?:if|whether|what|where|how|why|the\s+status|for\b)|is\s+|are\s+|does\s+|do\s+you\s+see|can\s+you\s+(?:see|tell)|what\s+|where\s+|which\s+|how\s+many|who\s+)/iu;

const LOCATION_ONLY =
  /^(?:(?:please|just|only)\s+)*(?:highlight|annotate|circle|locate|point (?:out|to)|show me where|tell me where|where (?:is|are|can|do|should)|how (?:do|can|to|should)|what (?:if|happens))\b|(?:只(?:需|要)?(?:告诉|指出|标(?:出|注)|圈出|显示)|在哪里点|哪里点击|如何点击|怎么点|点击.{0,18}(?:会怎样|有什么用|是什么意思))|^(?:请|帮我)?(?:定位|指出|标出|圈出)/iu;
const OPERATION =
  /\b(?:open|launch|drag|scroll|type|press|submit|delete|send|save|toggle|select|switch|close|fill|paste|rename|download|install)\b|打开|启动|拖动|拖拽|滚动|输入|按下|提交|删除|发送|保存|切换|关闭|粘贴|勾选|选中|填写/iu;
const CONDITIONAL =
  /\b(?:if|unless|only when|provided that)\b|如果|若|才点|才可以|仅当|只有|否则|的话|就不用/iu;
const QUESTION =
  /^(?:what|which|why|where|when|how|who|did|does|is|are|explain|describe|tell me about)\b|^(?:请问|为什么|如何|怎么|是否|什么|在哪|解释)|(?:是什么|了吗|在哪里)[？?。]*$/iu;

export function goalRequirement(raw: string): GoalRequirement {
  const goal = raw.trim().replace(/"[^"\n]*"|“[^”\n]*”/gu, "…");
  if (NO_CLICK.test(goal)) {
    const primary = goal.replace(OTHER_TARGET_VETO, "");
    if (
      CLICK.test(primary) &&
      CONDITIONAL.test(primary) &&
      !NO_CLICK.test(primary) &&
      !LOCATION_ONLY.test(primary) &&
      !QUESTION.test(primary)
    )
      return "conditional";
    return "read_only";
  }
  const click = CLICK.test(goal);
  if (
    (LOCATION_ONLY.test(goal) || READ_ONLY_QUERY_INTENT_RE.test(goal)) &&
    (!click ||
      !/(?:\b(?:then|and)\s+(?:click|tap)|然后点|再点|并点)/iu.test(goal))
  )
    return "read_only";
  if (QUESTION.test(goal)) return click ? "read_only" : "other";
  if (click) return CONDITIONAL.test(goal) ? "conditional" : "click";
  if (OPERATION.test(goal)) return "operation";
  return "other";
}

/** Ordinary Q&A needs no target-specific Fast or Slow instructions. */
export function needsLocationProtocol(goal: string): boolean {
  const kind = goalRequirement(goal);
  return (
    kind === "click" ||
    kind === "conditional" ||
    (kind === "read_only" &&
      (CLICK.test(goal) || NO_CLICK.test(goal) || LOCATION_ONLY.test(goal)))
  );
}

export function isClickVerb(verb: string): boolean {
  return verb === "click" || verb === "double_click" || verb === "right_click";
}

export function locationIssue(value: unknown): LocationIssue | undefined {
  return value === "target_not_found" || value === "needs_clarification"
    ? value
    : undefined;
}

/** A verifier can choose a search or a question. It cannot mint a receipt. */
export function reviewDecision(
  decision: LiveSlowDecision,
  evidence: {
    requirement: GoalRequirement;
    missingClick: boolean;
    noGuiEvidence: boolean;
    clickEffectUnknown: boolean;
    hadReply: boolean;
    issue?: LocationIssue;
  },
): LiveSlowDecision {
  const {
    requirement,
    missingClick,
    noGuiEvidence,
    clickEffectUnknown,
    hadReply,
    issue,
  } = evidence;
  if (decision.reason === "invalid_slow_decision") return decision;
  const stop = (
    reason: LiveSlowDecision["reason"],
    userReply?: string,
  ): LiveSlowDecision => ({
    taskCompleted: false,
    shouldContinue: false,
    nextActionPlan: "",
    ...(reason ? { reason } : {}),
    ...(userReply ? { userReply } : {}),
  });
  if (
    issue === "needs_clarification" ||
    decision.reason === "needs_clarification"
  ) {
    return stop("needs_clarification", decision.userReply);
  }
  // A state-based task can still use read-only verification and the existing
  // stuck handoff. The worker blocks all mutations after an uncertain click.
  if (
    clickEffectUnknown &&
    !(
      requirement === "operation" &&
      decision.shouldContinue &&
      !decision.taskCompleted
    )
  ) {
    return stop("click_effect_unknown");
  }
  const missingAction =
    missingClick || (noGuiEvidence && requirement === "operation" && hadReply);
  if (
    decision.taskCompleted &&
    (missingAction || issue === "target_not_found")
  ) {
    return stop(hadReply ? "needs_clarification" : "missing_action_receipt");
  }
  if (!decision.taskCompleted && !decision.shouldContinue && !decision.reason) {
    // Older verifiers may pause without a reason. Preserve a question the
    // user already heard without guessing from the language of its summary.
    if (missingAction && (hadReply || decision.userReply))
      return { ...decision, reason: "needs_clarification" };
    if (issue) return { ...decision, reason: issue };
  }
  return decision;
}

/** Only bind an explicit disambiguation to a target the user names.
 * A generic "yes" must never authorize another action. */
export function clarificationAnswer(
  input: string,
  question: string,
): "resume" | "ambiguous" | "cancel" | undefined {
  const text = input
    .trim()
    .replace(/[.。!！]+$/u, "")
    .trim();
  if (
    /^(?:取消|算了|不用了|不要了|停止|cancel|stop|never mind|no)$/iu.test(text)
  )
    return "cancel";
  if (/^(?:yes|ok|对|是|是的|好|好的|嗯|就是它|对的)$/iu.test(text))
    return "ambiguous";
  const confirmed =
    /^(?:(?:对(?:的)?|是的)[，, ]*(?:就是)?|就是|yes[,\s]+(?:the )?)(.+)$/iu.exec(
      text,
    );
  const name = (confirmed?.[1] ?? text).trim();
  if (name.length < 2 || name.length > 60 || !/^[\p{L}\p{N} ._-]+$/u.test(name))
    return;
  if (!confirmed && goalRequirement(name) !== "other") return;
  // Do not accept a substring of a different control name.
  const escaped = name.replace(/\./gu, "\\.");
  return new RegExp("(?<![a-z0-9_])" + escaped + "(?![a-z0-9_])", "iu").test(
    question,
  )
    ? "resume"
    : undefined;
}
