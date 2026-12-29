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
export const SINGLE_CLICK_INTENT_RE =
  /\b(?:click|double[\s-]?click|right[\s-]?click|tap|press|hit|select|choose|toggle|uncheck|tick|untick|focus|close|dismiss|minimize|maximize|turn\s+(?:on|off)|enable|disable|check\s+(?:the\s+|this\s+|that\s+)?(?:[A-Za-z0-9_-]+\s+){0,3}(?:checkbox|check\s*box|box|option|toggle))\b|(?:点击|双击|右键|点一下|点开|点选|按下|按一下|勾选|取消勾选|切换|开启|启用|停用|关闭|最小化|最大化|选中|聚焦)/iu;

export const SINGLE_DRAG_INTENT_RE = /\bdrag\b|(?:拖动|拖拽)/iu;

const NEGATIVE_CLICK_INTENT_RE =
  /\b(?:do\s+not|don't|never|avoid|without)\s+(?:(?:double|right|left)[ -])?(?:click|clicking|tap|tapping|press|pressing|interact|operate|turn|toggle|enable|disable|select|choose|open|close|check|uncheck|tick|untick|hit|drag|dismiss|focus|minimize|maximize)\b|(?:不要|别|请勿|切勿|禁止|不用|无需|不准|不可|不能)(?:去|再)?(?:点击|单击|双击|右键|点一下|点按|点选|按下|按|点|操作|执行|开启|打开|启用|停用|关闭|切换|选中|勾选|拖动|拖拽)|(?:不点击|别点|勿点)/iu;
const NO_CLICK =
  /\b(?:(?:do\s+not|don['’]t|never|without|avoid|no)\s+(?:\w+[\s-]+){0,2}(?:click(?:ing|s)?|tap(?:ping)?|press(?:ing)?|interact|operate)|read[ -]only)\b|(?:不要|不许|禁止|不准|不能|不用|无需|别|切勿|不可|勿|不)(?:再|去|直接|帮我|实际|进行|任何|用鼠标){0,3}(?:点|双击|单击|右键|按|操作|执行)|只读/iu;
// Keep prohibitions on the requested action and live corrections binding.
// A control named Read-Only is distinct from a request for read-only access.
export function hasPointerVeto(goal: string): boolean {
  const text = goal
    .replaceAll("’", "'")
    .replace(
      /\b(enable|disable|toggle|click|select) (?:the )?read-only(?=\s*(?:mode|button|checkbox)?[.!]?$)/iu,
      "$1 control",
    );
  return NEGATIVE_CLICK_INTENT_RE.test(text) || NO_CLICK.test(text);
}

// Only a distinct, trailing exclusion may be separated from an affirmative
// action. Do not discard another prohibition or user amendment in its scope.
function primaryRequest(goal: string): string | undefined {
  if (/[\r\n?？]| \| Live user updates:/u.test(goal)) return;
  const match =
    /(?:^|[:：]\s*)((?:please\s+)?(?:click|tap|drag)\s+(.+?))\s*(?:[.,;—]\s*|\s+)(?:(if\s+[^,]+),\s*)?(?:do not|don't|never|without|avoid)\s+(?:click(?:ing)?|tap(?:ping)?)\s+([^.,;—]+)[.!]?$/iu.exec(
      goal,
    ) ??
    /((?:请)?(?:点击|点一下|点|拖动|拖拽)(.+?))[，,。]\s*(?:不要|别|禁止)点(?:击)?([^，。]+)[。]?$/u.exec(
      goal,
    );
  if (
    !match ||
    hasPointerVeto(goal.slice(0, match.index)) ||
    hasPointerVeto(match[1]!)
  )
    return;
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/["“”]/gu, "")
      .trim()
      .replace(/^(?:the |any )/u, "")
      .replace(/\s+(?:button|icon)$/u, "");
  const requested = normalize(match[2]!);
  const excluded = normalize(match.at(-1)!);
  if (
    !excluded ||
    /^(?:it|anything|anywhere|button|icon|this|that|here|任何.*|它|这个)$/iu.test(
      excluded,
    )
  ) {
    if (!match[4] || !match[3]) return;
  } else if (
    requested.includes(excluded) ||
    excluded.includes(requested) ||
    hasPointerVeto(excluded)
  )
    return;
  return (
    goal.slice(0, match.index) +
    match[1] +
    (match[4] && match[3] ? " " + match[3] : "")
  );
}

export const READ_ONLY_QUERY_INTENT_RE =
  /(?:只|只需|仅|仅仅)(?:告诉我|说明|查看|检查|确认|回答|报告|回复|标出|指出|看一眼|看看)|^\s*(?:请)?(?:帮我)?(?:告诉我|查看|查一下|看看|确认一下|检查一下|问一下)|^\s*(?:tell\s+me\s+(?:only|where|what|if|whether)|just\s+(?:tell|show|check|report|answer|look)|only\s+(?:tell|check|report|answer|inspect|show)|check\s+(?:if|whether|what|where|how|why|the\s+status|for\b)|is\s+|are\s+|does\s+|do\s+you\s+see|can\s+you\s+(?:see|tell)|what\s+|where\s+|which\s+|how\s+many|who\s+)/iu;

const LOCATION_ONLY =
  /^(?:(?:please|just|only)\s+)*(?:highlight|annotate|circle|locate(?![:：])|point (?:out|to)|show me where|tell me where|where (?:is|are|can|do|should)|how (?:do|can|to|should)|what (?:if|happens))\b|(?:只(?:需|要)?(?:告诉|指出|标(?:出|注)|圈出|显示)|在哪里点|哪里点击|如何点击|怎么点|点击.{0,18}(?:会怎样|有什么用|是什么意思))|^(?:请|帮我)?(?:定位|指出|标出|圈出)/iu;
const OPERATION =
  /\b(?:open|launch|drag|scroll|type|press|submit|delete|send|save|toggle|select|switch|close|fill|paste|rename|download|install)\b|打开|启动|拖动|拖拽|滚动|输入|按下|提交|删除|发送|保存|切换|关闭|粘贴|勾选|选中|填写/iu;
const CONDITIONAL =
  /\b(?:if|unless|only when|provided that)\b|如果|若|才点|才可以|仅当|只有|否则|的话|就不用/iu;
const QUESTION =
  /^(?:what|which|why|where|when|how|who|did|does|is|are|explain|describe|tell me about)\b|^(?:请问|为什么|如何|怎么|是否|什么|在哪|解释)|(?:是什么|了吗|在哪里)[？?。]*$/iu;

export function goalRequirement(raw: string): GoalRequirement {
  const text = raw.trim().replaceAll("’", "'");
  const unquoted = text.replace(/"[^"\n]*"|“[^”\n]*”/gu, "…");
  // Ignore quoted instructions in a typing task, but compare actual
  // label names when an exclusion appears outside the quotes.
  const goal = hasPointerVeto(unquoted) ? primaryRequest(text) : unquoted;
  if (!goal) return "read_only";
  const click = CLICK.test(goal);
  if (
    (LOCATION_ONLY.test(goal) || READ_ONLY_QUERY_INTENT_RE.test(goal)) &&
    (!click ||
      !/(?:\b(?:then|and)\s+(?:click|tap)|然后点|再点|并点)/iu.test(goal))
  )
    return "read_only";
  if (QUESTION.test(goal)) return click ? "read_only" : "other";
  if (click) return CONDITIONAL.test(goal) ? "conditional" : "click";
  if (
    OPERATION.test(goal) ||
    SINGLE_CLICK_INTENT_RE.test(goal) ||
    SINGLE_DRAG_INTENT_RE.test(goal)
  )
    return "operation";
  return "other";
}

/** Ordinary Q&A needs no target-specific Fast or Slow instructions. */
export function needsLocationProtocol(goal: string): boolean {
  const kind = goalRequirement(goal);
  return (
    kind === "click" ||
    kind === "conditional" ||
    (kind === "operation" &&
      SINGLE_CLICK_INTENT_RE.test(goal) &&
      !SINGLE_DRAG_INTENT_RE.test(goal)) ||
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
    clickEffectUnknown: boolean;
    hadReply: boolean;
    issue?: LocationIssue;
  },
): LiveSlowDecision {
  const { requirement, missingClick, clickEffectUnknown, hadReply, issue } =
    evidence;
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
    return {
      ...stop("needs_clarification", decision.userReply),
      ...(decision.candidateLabels
        ? { candidateLabels: decision.candidateLabels }
        : {}),
    };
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
  if (
    decision.taskCompleted &&
    (missingClick || issue === "target_not_found")
  ) {
    return stop(hadReply ? "needs_clarification" : "missing_action_receipt");
  }
  if (!decision.taskCompleted && !decision.shouldContinue && !decision.reason) {
    // Older verifiers may pause without a reason. Preserve a question the
    // user already heard without guessing from the language of its summary.
    if (missingClick && (hadReply || decision.userReply))
      return { ...decision, reason: "needs_clarification" };
    if (issue) return { ...decision, reason: issue };
  }
  return decision;
}

export const askForControl = {
  en: "Which control should I click? Please give its name or location.",
  zh: "请说明要点击的控件名称或位置。",
};

const CONTROL_LABEL = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._+&'’-]{0,59}$/u;
const AFFIRMATIVE = /^(?:yes|ok|对|是|是的|好|好的|嗯|就是它|对的)$/iu;
const CANCEL = /^(?:取消|算了|不用了|不要了|停止|cancel|stop|never mind|no)$/iu;

export function candidateLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 8)
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().normalize("NFC"))
    .filter((v) => CONTROL_LABEL.test(v) && !CANCEL.test(v));
}

/** Match the complete user-supplied label, never an arbitrary piece of prose.
 * Older models can still ask a single, explicitly delimited question. */
export function clarificationAnswer(
  input: string,
  question: string,
  labels: readonly string[] = [],
): "resume" | "ambiguous" | "cancel" | undefined {
  const text = input
    .trim()
    .replace(/[.。!！]+$/u, "")
    .trim()
    .normalize("NFC");
  if (CANCEL.test(text)) return "cancel";
  const confirmed =
    /^(?:(?:对(?:的)?|是的)[，, ]*(?:就是)?|就是|yes[,\s]+(?:the )?)(.+)$/iu.exec(
      text,
    );
  const name = (confirmed?.[1] ?? text).trim();
  const single =
    /^(?:你(?:是)?指(?:的是)?\s*|(?:did you mean|do you mean|click)\s+)[“"]?(.+?)[”"]?\s*(?:吗)?[?？]$/iu
      .exec(question.trim())?.[1]
      ?.trim();
  const options = labels.length ? labels : candidateLabels([single]);
  const exact = options.some(
    (label) => label.toLowerCase() === name.toLowerCase(),
  );
  if (AFFIRMATIVE.test(name) && !(exact && /^ok$/iu.test(name)))
    return "ambiguous";
  if (!CONTROL_LABEL.test(name)) return;
  if (exact) return "resume";
  // Only our own open question accepts a new name without a list of options.
  // A different task or a generic phrase must not inherit the pending click.
  if (
    !options.length &&
    (question === askForControl.en || question === askForControl.zh) &&
    !/^(?:the )?(?:name|location|control|button|it|位置|名字|名称|控件|按钮|那个|这个)$/iu.test(
      name,
    ) &&
    !QUESTION.test(name) &&
    !READ_ONLY_QUERY_INTENT_RE.test(name) &&
    !hasPointerVeto(name) &&
    !CLICK.test(name) &&
    !/^(?:(?:please\s+)?(?:open|close|send|delete|type|drag|press|run|save|switch|start|launch)\s+|(?:请|帮我|打开|关闭|发送|删除|输入|拖动|运行|启动|切换).+)/iu.test(
      name,
    )
  )
    return "resume";
  return;
}
