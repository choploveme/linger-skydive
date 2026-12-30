# 多步任务、计算和转交

## Sub-features

验证设置弹窗、可核对的计算、长任务和转交后的最终状态。

## How to get to it (user POV)

在练习设置页打开 Settings。开启 Auto-Sync，保存并确认。再用相同初态走一次取消。独立重复计算及需要转交的任务。

## Driving it with pilot and external observer

设置 `PLAYWRIGHT_MODULE_PATH` 和 `PLAYWRIGHT_CHROMIUM_EXECUTABLE`。执行 `node scripts/verification/pilot.mjs "$PROOF/pilot"`。检查五张截图和 pilot.json。保存后弹窗必须可见。确认后检查 applied。取消后弹窗必须隐藏。两次都应恰好四次点击。实机另由目标应用导出已保存状态。计算覆盖空列、十进制和错误列。转交时核对 `handoffId` 和 `finalHandoffId`。只允许 `handoffStatus=completed`。检查 `persisted=true` 与一次生效。

## Gotchas

pilot 已知控件，跳过模型和原生端。截图相同也可能有不同事件。只读评测页的终态标记。禁止用答案、题号或测试选择器参与真实模型决策。转交受理不能算完成。
