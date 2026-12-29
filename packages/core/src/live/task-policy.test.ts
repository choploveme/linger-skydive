import { describe, expect, it } from "vitest";
import { goalRequirement, clarificationAnswer } from "./task-policy.js";

describe("user goal constraints", () => {
  it.each([
    ["Click Apply if enabled. Never click any other button.", "conditional"],
    ["如果有空位才点预约，别点其他选项", "conditional"],
    [
      "Click Apply if enabled. Never click any other button. | Live user updates: do not click",
      "read_only",
    ],
    ["Do not click any other icon if the button disappears", "read_only"],
    ["Click an item | Live user updates: 不要点，只告诉我在哪", "read_only"],
    ["Click Send | Live user updates: 先别点", "read_only"],
    ["Point to the button, then click it", "click"],
    ["点击页面上loin。", "click"],
    ["Login 是什么", "other"],
    ['Type "do not click"', "operation"],
    ["Highlight Save", "read_only"],
  ])("recognizes %s as %s", (goal, expected) => {
    expect(goalRequirement(goal)).toBe(expected);
  });
  it("resumes only the named control", () => {
    expect(clarificationAnswer("对，就是 Login", "你指 Login 吗？")).toBe(
      "resume",
    );
    expect(
      clarificationAnswer("对，就是 Login", "你指 LoginHistory 吗？"),
    ).toBeUndefined();
    expect(clarificationAnswer("对", "你指 Login 吗？")).toBe("ambiguous");
    expect(clarificationAnswer("算了", "你指 Login 吗？")).toBe("cancel");
  });
});
