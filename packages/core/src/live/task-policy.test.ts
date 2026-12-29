import { describe, expect, it } from "vitest";
import {
  askForControl,
  goalRequirement,
  clarificationAnswer,
} from "./task-policy.js";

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
    ["Click Submit, do not click anything else", "click"],
    ["Click Submit, do not click Cancel", "click"],
    ['Click "Submit", do not click "Cancel"', "click"],
    ['Click "Submit", do not click "Submit"', "read_only"],
    ['Click Submit, do not click "Submit"', "read_only"],
    ["Click Submit, do not click Submit", "read_only"],
    ["Click Submit, do not click anything", "read_only"],
    ["Click Submit, never click it", "read_only"],
    ["Drag the slider without clicking Reset", "operation"],
    ["Disable Read-Only", "operation"],
    ["Do not enable Read-Only", "read_only"],
    ["Toggle Dark Mode", "operation"],
    ["Press Enter", "operation"],
    ["Close Settings", "operation"],
    ["Select Downloads", "operation"],
    ["turn on autosave", "operation"],
    ["请点击保存，不要点击取消", "click"],
    ["请点击保存，不要点击保存", "read_only"],
  ])("recognizes %s as %s", (goal, expected) => {
    expect(goalRequirement(goal)).toBe(expected);
  });
  it.each(["Save", "Submit", "Close", "Delete", "Send", "Open", "OK", "登录"])(
    "matches the entire label %s",
    (name) => {
      expect(clarificationAnswer(name, "Which control?", [name])).toBe(
        "resume",
      );
      expect(
        clarificationAnswer(name, "Which control?", [name + "记录"]),
      ).not.toBe("resume");
    },
  );
  it("distinguishes open questions from candidate selection and prose", () => {
    expect(clarificationAnswer("Login", askForControl.en)).toBe("resume");
    expect(clarificationAnswer("登录", askForControl.zh)).toBe("resume");
    expect(clarificationAnswer("Yes, location", askForControl.en)).not.toBe(
      "resume",
    );
    expect(clarificationAnswer("OK", askForControl.en)).toBe("ambiguous");
    expect(clarificationAnswer("Yes", "Did you mean Yes?", ["Yes"])).toBe(
      "ambiguous",
    );
    expect(clarificationAnswer("登录", "你指登录记录吗？")).not.toBe("resume");
    expect(
      clarificationAnswer("Login", "Did you mean Login?", ["Logout"]),
    ).not.toBe("resume");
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
