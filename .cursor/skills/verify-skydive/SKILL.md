---
name: verify-skydive
description: Verify Linger Skydive CLI, companion and host behavior, evaluate changes to controls, voice, interruption and reply paths, and enforce benchmark and performance claims.
---

# Verify Skydive

按 [pstack 约定](../PSTACK.md)先复现，再比较。先读[功能地图](features/README.md)。验收号为 WHI-2095。按每个受影响入口保留变更前后证据。

按[重构复跑说明](../../../scripts/verification/README.md)选择日常检查、两版回放或正式认证。

## Launch

在仓库根目录运行。使用 Node 22.15+ 和仓库指定的 pnpm。优先使用干净副本。命令行检查不用模型、麦克风或前台桌面。

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/verification/skydive.mjs --help
```

## Doctor

```sh
git rev-parse HEAD
git status --short
node packages/cli/bin/linger-skydive.mjs doctor
node scripts/verification/skydive.mjs size
```

doctor 只检查运行时和本地通信目录。未设置原生端路径时也可能成功。实机另查应用版本、签名、录屏、辅助功能和麦克风。任一缺失就记录阻塞。参照[启动与授权](../../../docs/macos-acceptance.md)。共享桌面有人使用时只跑无界面检查。

## Drive

```sh
node --test --test-concurrency=1 scripts/verification/*.test.mjs
node scripts/verification/skydive.mjs smoke
```

启动成功须看到六条 demo 检查全部通过。选[对应功能](features/README.md)跑真实入口。本地报告不授予认证。独立工作流才有权放行。命令和证据格式见[验收手册](acceptance.md)。

## Evidence

把输出保存在仓库外的新私有目录。记录提交、构建摘要、机器、设置、输入、动作及外部结果。观察端独立确认结果。涉及副作用时同时检查目标状态与次数。拒绝、接管和回退都保留。只使用公开测试数据。不得提交实机录音、截图、终稿、个人信息或密钥。

## Cleanup

smoke 自动移除自己的临时目录。pilot 自动关闭自己的无头浏览器。输出目录保留。前台试验只停止本次启动的进程。核对按键已释放、目标窗口无残留输入。保留证据并核对摘要。不得按进程名清理。

## Helpers

`node scripts/verification/skydive.mjs --help` 列出全部子命令。执行 `node scripts/verification/pilot.mjs "$PROOF/pilot"` 前配置 Playwright。两个入口都从仓库根目录调用。维护时执行上游 [maintain-verification-skill](../maintain-verification-skill/SKILL.md)。不要自动执行外部写入。
