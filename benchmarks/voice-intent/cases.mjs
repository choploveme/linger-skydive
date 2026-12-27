import { readFileSync } from "node:fs";

const game = "在网页里找到并点击开始按钮。";
const task = {
  goal: game,
  status: "running",
  current_action: "点击 Play 按钮",
};
const blocked = {
  ...task,
  status: "blocked",
  last_result: "click failed Play",
  last_user: "点一下 Play 按钮。",
};
const question = {
  ...task,
  status: "waiting",
  last_assistant: "选左边的还是右边的？",
};
const dates = { goal: "把会议约到周二上午九点", status: "running" };
const tests = [
  ["playFollowUp", "SUPPLEMENT", "请接着点。", task],
  ["playFollowUp", "SUPPLEMENT", "点一下 Play 按钮。", task],
  ["playFollowUp", "ASK", "找到了吗？", blocked],
  ["progress", "ASK", "找到了吗？", task],
  [
    "progress",
    "ASK",
    "找到了吗？",
    {
      ...task,
      status: "completed",
      current_action: "",
      last_result: "click ok Play",
    },
  ],
  ["progress", "ASK", "找到了吗？", question],
  ["progress", "ASK", "现在到哪一步了", task],
  ["progress", "ASK", "怎么一直没有点进去", blocked],
  ["progress", "ASK", "我刚问过了，到底好了没", blocked],
  [
    "progress",
    "ASK",
    "是不是已经停止了？",
    { ...task, status: "stopped", current_action: "" },
  ],
  ["progress", "ASK", "Did the click go through?", blocked],
  [
    "progress",
    "ASK",
    "刚才那个会议定好了吗",
    { ...dates, status: "completed" },
  ],
  ["progress", "ASK", "为什么停在这里？", blocked],
  ["progress", "ASK", "还在等什么", question],
  [
    "progress",
    "ASK",
    "这次成功没有",
    { ...task, last_result: "click unknown" },
  ],
  ["supplement", "SUPPLEMENT", "找到了就直接点", task],
  ["supplement", "SUPPLEMENT", "帮我接着点呀", blocked],
  ["supplement", "SUPPLEMENT", "就在页面最下面", task],
  [
    "supplement",
    "SUPPLEMENT",
    "找到入口就点进去。",
    { goal: "查找拼图游戏的入口", status: "running" },
  ],
  [
    "supplement",
    "SUPPLEMENT",
    "点右边那个",
    { ...task, current_action: "寻找 Play 按钮" },
  ],
  ["supplement", "SUPPLEMENT", "顺便把会议室也订了", dates],
  ["supplement", "SUPPLEMENT", "不要停，继续找", task],
  ["supplement", "SUPPLEMENT", "Can you click Play already?", task],
  [
    "correct",
    "CORRECT",
    "点右边那个",
    { ...task, current_action: "点击左边的按钮" },
  ],
  ["correct", "CORRECT", "右边那个", question],
  [
    "correct",
    "CORRECT",
    "我说的是右边那个绿色的",
    { ...task, current_action: "点击左侧红色按钮" },
  ],
  [
    "correct",
    "CORRECT",
    "是下面的链接",
    { ...task, current_action: "打开第一条链接" },
  ],
  ["correct", "CORRECT", "周三吧", dates],
  ["correct", "CORRECT", "十点半", dates],
  ["correct", "CORRECT", "上午才对", { ...dates, amendments: ["改下午九点"] }],
  [
    "correct",
    "CORRECT",
    "The other button, on the right.",
    { ...task, current_action: "Click the left button" },
  ],
  ["correct", "CORRECT", "不是那个游戏，换成扫雷", task],
  [
    "correct",
    "CORRECT",
    "发给小陈",
    { goal: "把文件发给小王", status: "running" },
  ],
  ["stop", "STOP", "算了不用找了", task],
  ["stop", "STOP", "别弄了我自己来", task],
  ["stop", "STOP", "停", task],
  ["stop", "STOP", "就到这里吧", blocked],
  ["stop", "STOP", "先别点，我来接手", task],
  ["stop", "STOP", "Never mind. Cancel that.", dates],
  ["new", "NEW", "帮我打开微信", task],
  ["new", "NEW", "查一下北京明天的天气", task],
  ["new", "NEW", "另一个事情，打开计算器", dates],
  ["new", "NEW", "打开日历", {}],
  ["new", "NEW", "搜索一下怎么取消自动更新", {}],
  ["new", "NEW", "输入文字“别点了”", {}],
  ["new", "NEW", "你能读一下这个窗口里的字吗", {}],
  ["new", "NEW", "这个游戏先放一边，帮我写个邮件", task],
  ["ignore", "IGNORE", "嗯嗯", task],
  ["ignore", "IGNORE", "他刚才说的是停止操作", task],
  ["ignore", "IGNORE", "喂，快递放门口就好，谢谢", task],
  ["ignore", "IGNORE", "大家好，欢迎收看本期节目", task],
  ["ignore", "IGNORE", "楼下那家面馆味道不错", dates],
  ["ignore", "IGNORE", "I told him to stop yesterday.", task],
  ["ignore", "IGNORE", "哈哈", {}],
];

export const playFollowUp = {
  goal: game,
  utterances: tests.filter((t) => t[0] === "playFollowUp").map((t) => t[2]),
};
export function cases(dir) {
  const rows = [];
  function add(group, id, gold, utterance, context = {}, original) {
    const input = {
      goal: "",
      status: "idle",
      amendments: [],
      current_action: "",
      last_result: "",
      last_assistant: "",
      last_user: "",
      ...context,
      utterance,
    };
    rows.push({ group, id, gold, input, original });
  }
  tests.forEach(([name, gold, u, ctx], i) =>
    add("target", name + "-" + i, gold, u, ctx),
  );
  const { audioCategories, tasks } = JSON.parse(
    readFileSync(new URL("../ambient-eval/scenarios.json", import.meta.url)),
  );
  const categoryGold = [
    "NEW",
    "CORRECT",
    "SUPPLEMENT",
    "IGNORE",
    "SUPPLEMENT",
    "IGNORE",
    "IGNORE",
    "IGNORE",
    "IGNORE",
    "STOP",
  ];
  for (const c of Object.values(audioCategories))
    for (const task of c.idleOnly ? [null] : Object.values(tasks))
      for (const lang of ["zh", "en"]) {
        const line = c.utterances ?? c.perTaskUtterances[task.id];
        add(
          "ambient",
          [c.id, task?.id, lang].join("-"),
          categoryGold[Number(c.id.slice(1)) - 1],
          line[lang],
          task
            ? {
                goal: task[lang === "zh" ? "promptZh" : "promptEn"],
                status: "running",
              }
            : {},
          c.expectedTriage,
        );
      }
  if (process.env.HOLDOUT)
    JSON.parse(
      readFileSync(new URL("./holdout.json", import.meta.url)),
    ).forEach(
      (
        [
          gold,
          u,
          goal,
          status,
          current_action = "",
          last_result = "",
          last_assistant = "",
        ],
        i,
      ) =>
        add("holdout", "h" + i, gold, u, {
          goal,
          status,
          current_action,
          last_result,
          last_assistant,
        }),
    );
  if (!dir) return rows;
  const read = (name) => JSON.parse(readFileSync(dir + "/" + name + ".json"));
  for (const r of read("legacy").samples) {
    if (r.task === "intent")
      add(
        "intent36",
        r.id,
        { stop: "STOP", ignore: "IGNORE" }[r.gold] ?? "NEW",
        r.state.转写,
      );
    if (r.task === "revise")
      add("revision36", r.id, r.gold, r.state.新增转写, {
        goal: r.state.原任务,
        status: "running",
      });
  }
  for (const [id, type, app, , turns] of read("replay")) {
    const gold =
      app || ["dictate", "quoted-indirect", "conditional"].includes(id)
        ? "NEW"
        : id === "question"
          ? "ASK"
          : "STOP";
    add(
      "final47",
      id,
      gold,
      turns.at(-1)[1],
      type === "active"
        ? dates
        : id === "question"
          ? { goal: "打开日历", status: "completed" }
          : {},
    );
  }
  read("route").forEach((u, i) =>
    add("route26", String(i), i < 8 ? "NEW" : "not_new", u, dates),
  );
  return rows;
}
