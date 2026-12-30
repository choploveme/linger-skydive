# 启动与诊断

## Sub-features

从原生命令行检查通信。分别核验宿主与独立端的唤起和设置。

## How to get to it (user POV)

在仓库根目录按[启动步骤](../SKILL.md#launch)安装并构建。先查宿主的实际快捷键。单独运行 `pnpm standalone` 时，macOS 默认用 Command+Shift+Space。Windows 默认用 Ctrl+Shift+Space。分别核实是否改过。`serve` 的配置另查。

## Driving it with CLI

先运行 `node scripts/verification/skydive.mjs smoke`。检查认证、脱敏、预演、引导禁点、派发回执和设置往返。macOS 构建步骤见[运行说明](../../../../docs/macos-acceptance.md#run-from-source)。Windows 构建后运行 `native/windows/target/release/skydive-helper.exe --self-test-protocol`。自检只验证内存中的协议帧。另用 `--launch-win` 核对 `--stdio` 通信。手动唤起后检查输入框和当前模式。重启后再检查设置持久化。

在 Windows 运行 `pnpm standalone --launch-win native/windows/target/release/skydive-helper.exe`。核对 `ready` 中的 `companion_app` 和 `companion_pid`。原生端缺失时也可能出现 `ready`。其中 `mode` 表示配置来源。实际控制模式以界面为准。

## Gotchas

smoke 先跑 doctor，再跑 demo。仅 doctor 读取 `SKYDIVE_COMPANION_BIN`。不设时跳过路径检查。传入不存在的路径时，doctor 退出 1，smoke 退出 2。路径存在也只代表检查过路径。demo 使用模拟模型和模拟原生端。实机派发另查目标应用。权限按应用和本轮运行记录。
