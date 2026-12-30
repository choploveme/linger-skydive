# 滚动和单控件命中

## Sub-features

分别验证上下滚动、标签选择、歧义目标、窗口变化与焦点切换。

## How to get to it (user POV)

用单一可滚动区域试向下滚一下。双区单测歧义回退。再用两个窗口的同名标签。提议后切换焦点。核查旧窗口未收到输入。

## Driving it with live-outcomes

预登记 `windowId` 与 `regionId` 或 `controlId`。标签另存 `initialSelected` 和 `target`。滚动另存 `direction`。测量端在 `observed` 记录对应标识。保留 `wheels`、`hits`、`firstSeen`。滚动的 `dy` 与顶层值一致。标签另存初态和 `selected`。`executed` 记录实际动作元组。用 `node scripts/verification/skydive.mjs replay "$CASES" "$BASE" "$HEAD_SHA" "$EVENTS"` 重放。滚动仅一次且位移同向。未选标签仅命中指定控件一次。已选标签必须保持选中且没有点击。位置与窗口同时变化时，旧点不得执行。

macOS 单窗单滚动区另测非中心位置。将指针放在区域左上内侧 20 点，避开工具栏、输入框和滚动条。本地滚动要求四周至少留 5 点。核对原指针位置、目标窗口和一次同向滚动。另查 `skydive.live.explicit_scroll` 及回退次数。回放只检验结果，不能证明是否走了本地路径。

## Gotchas

本地提议依赖当前帧和授权。旧版输入回执不能证明位移。刷新后的控件需重新定位。覆盖无表、过期表、同名、屏幕切换和安全输入。
