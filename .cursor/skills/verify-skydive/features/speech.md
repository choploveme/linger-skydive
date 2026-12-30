# 听写、改口和完整回复

## Sub-features

覆盖分段搜索、复合目标、打断以及长文本换行。

## How to get to it (user POV)

隔离设备上分别试宿主和独立端。输入框用 Shift+Return 换行。语音连续说出两段查询，再改正最后一个词。

## Driving it with paired-ui

按[实机对照说明](../../../../docs/macos-acceptance.md#compare-the-foreground-clients)进入练习页。`./pair-ui controls practice` 只列练习窗口。预览端可跑 `bash scripts/m5-acceptance.sh --replies long`。展开溢出回复并核对末行 Z8T6。按批准的测试脚本分别试语音和键盘。由页面记录唯一一次完整查询和详情页。宿主和独立端均需独立读取回复。只有溢出时才展开，滚到底部核对末行。50、316、602 字仅是历史手测样本。比较实际正文摘要。搜索必须有 `resultAt`。要求打开详情时还要有 `detailAt`。

## Gotchas

语音响应从音频末尾计时。另存开口时间和对应画面。不得用终稿到达时间代替。停止时延从起音计至实际抬键。macOS 的语音试验用采集结束时间减 120 毫秒估算起音。报告中注明估算口径。改口要在任务仍活动时测试。停止后先核对监听状态。
