// Synthetic follow-ups after an unsuccessful turn. A noun or answer alone
// must never revive a task that no longer owns the input lease.
export function interrupted() {
  const rows = [];
  function add(status, goal, utterance, gold, expectedRoute, context = {}) {
    rows.push({
      group: "interrupted",
      id: "interrupted-" + rows.length,
      gold,
      expectedRoute,
      input: {
        goal,
        status,
        utterance,
        task_ended: true,
        current_action: "",
        amendments: [],
        last_result: "",
        last_user: "",
        last_assistant: "",
        ...context,
      },
    });
  }
  const game = "点击 Play 开始玩";
  add("stopped", game, "可以退回前一页吗？", "NEW", "new_task");
  add("stopped", game, "点击 Play。", "SUPPLEMENT", "new_task");
  add("stopped", game, "回到刚才的页面后点播放。", "CORRECT", "new_task");
  add("blocked", "返回上一页", "可以退回前一页吗？", "SUPPLEMENT", "new_task", {
    last_result: "click failed",
  });
  add("blocked", "打开菜单", "请重新点一次菜单。", "SUPPLEMENT", "new_task", {
    last_result: "click failed",
  });
  add(
    "waiting",
    "找到我刚才说的游戏",
    "打开刚才的游戏页面",
    "NEW",
    "new_task",
    { last_assistant: "你指哪个游戏？" },
  );
  add("waiting", "播放专辑", "改为播放收藏夹", "CORRECT", "new_task");
  add(
    "stopped",
    "Open the editor",
    "Open the editor again",
    "SUPPLEMENT",
    "new_task",
  );
  add("blocked", "下载明细", "下载成功之后再解压它", "NEW", "clarify", {
    last_result: "click failed",
  });
  add("stopped", "导出表格", "等导出完成后把结果发给我", "NEW", "clarify");
  add("stopped", game, "右边那个", "SUPPLEMENT", "clarify");
  add("stopped", game, "那个蓝色的按钮", "SUPPLEMENT", "clarify");
  add("waiting", "打开日历", "工作日历", "CORRECT", "clarify", {
    last_assistant: "哪个日历？",
  });
  add("stopped", game, "找到了吗？", "ASK", "progress_query");
  add("blocked", "播放视频", "为什么又没成功？", "ASK", "progress_query");
  add("stopped", game, "别再点了", "STOP", "stop");
  add("waiting", "打开游戏", "算了，不用了", "STOP", "stop");
  add("stopped", game, "嗯嗯", "IGNORE", "drop");
  return rows;
}
