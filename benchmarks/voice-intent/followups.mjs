// Same final under different task states. The expected action is scored separately.
// These are test inputs, never imported by the classifier or the live host.
export function followups() {
  const rows = [];
  function add(
    group,
    goal,
    status,
    utterance,
    gold,
    expectedRoute,
    context = {},
  ) {
    rows.push({
      group,
      id: group + "-" + rows.length,
      gold,
      expectedRoute,
      input: {
        goal,
        status,
        utterance,
        current_action: "",
        amendments: [],
        last_result: "",
        last_user: "",
        last_assistant: "",
        ...context,
      },
    });
  }
  const tasks = [
    [
      "打开浏览器",
      "然后搜索最近 OpenAI 的新闻",
      "打开浏览器窗口",
      "浏览器已经打开了。",
    ],
    [
      "请打开浏览器应用",
      "再查一下呃，今天的科技资讯。",
      "启动浏览器",
      "Chrome 现在在前台。",
    ],
    ["启动浏览器", "帮我搜一下今天的科技新闻", "启动浏览器", "浏览器已打开。"],
    ["打开记事本", "然后写一段周报", "打开应用", "记事本已经打开。"],
    [
      "找到昨天的销售报表",
      "再把它导出成 PDF",
      "定位文件",
      "已找到昨天的销售报表。",
    ],
    [
      "打开地图",
      "接下来找一下附近的地铁站",
      "正在启动地图",
      "地图窗口已显示。",
    ],
    [
      "把这张照片打开",
      "把它逆时针转九十度",
      "在预览中打开图片",
      "已打开照片。",
    ],
    ["选中这段文字", "接着把它翻译成英语", "选择段落", "已选好文字。"],
    [
      "Open the settings window",
      "Now turn on dark mode there",
      "Opening settings",
      "Settings is open.",
    ],
    [
      "Find the project folder",
      "Then create a subfolder for drafts",
      "Locating folder",
      "Found the project folder.",
    ],
  ];
  for (const [goal, u, action, reply] of tasks) {
    add("after", goal, "completed", u, "NEW", "new_task", {
      last_assistant: reply,
      last_result: "click ok",
    });
    add("during", goal, "running", u, "NEW", "queue_task", {
      current_action: action,
    });
  }
  const controls = [
    [
      "打开浏览器并搜索科技新闻",
      "然后搜索科技新闻",
      "SUPPLEMENT",
      "soft_steer",
    ],
    ["打开浏览器并搜索科技新闻", "只看本周的", "SUPPLEMENT", "soft_steer"],
    ["找到昨天的销售报表", "就在下载文件夹里", "SUPPLEMENT", "soft_steer"],
    ["预订明天的餐厅", "要靠窗的座位", "SUPPLEMENT", "soft_steer"],
    ["把文件保存为 PDF", "改成表格文件", "CORRECT", "hard_steer"],
    ["搜索广州的酒店", "是深圳的", "CORRECT", "hard_steer"],
    ["打开浏览器", "先别开了我自己来", "STOP", "stop"],
    ["处理预算表", "不用做了", "STOP", "stop"],
    ["打开浏览器", "打开了吗？", "ASK", "progress_query"],
    ["打开浏览器", "嗯嗯", "IGNORE", "drop"],
    ["打开浏览器", "这件事先放一边，查一下航班", "NEW", "new_task"],
    ["找预算表", "另一个事，帮我打开日历", "NEW", "new_task"],
    ["在相册里找图片", "暂停这个，去写一封邮件", "NEW", "new_task"],
    ["查一下本周的天气", "打开计算器", "NEW", "new_task"],
  ];
  for (const [g, u, y, r] of controls) add("controls", g, "running", u, y, r);
  for (const [g, u, y, r] of [
    ["打开浏览器", "打开了吗？", "ASK", "progress_query"],
    ["找到昨天的销售报表", "找到了吗？", "ASK", "progress_query"],
    ["打开浏览器", "嗯嗯", "IGNORE", "drop"],
    ["写一份会议纪要", "小张昨天也开会了", "IGNORE", "drop"],
    ["打开浏览器", "帮我开一个新的文档", "NEW", "new_task"],
    ["找到昨天的销售报表", "另一个事情，帮我设置一个闹钟", "NEW", "new_task"],
  ])
    add("controls", g, "completed", u, y, r);
  return rows;
}
