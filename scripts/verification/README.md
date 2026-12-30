# 用 verify-skydive 验收重构

从仓库根目录运行。先选[用户路径](../../.cursor/skills/verify-skydive/features/README.md)，再记录改动前后的外部结果。Codex 和 Cursor 共用[项目技能](../../.cursor/skills/verify-skydive/SKILL.md)。

## 每次提交先跑什么

使用 Node 22.15+ 和仓库指定的 pnpm。下列检查不调用模型，不控制桌面。

```sh
pnpm install --frozen-lockfile
pnpm build
node --test --test-concurrency=1 scripts/verification/*.test.mjs
node scripts/verification/skydive.mjs smoke
node scripts/verification/skydive.mjs size
```

[普通 CI](../../.github/workflows/skydive-verification.yml) 执行同一组命令。合约测试覆盖错误窗口、重复提交、过期证据和停止后又输入等反例。smoke 用真实命令行和本地通信检查六项行为，模型和原生端使用模拟实现。size 只统计 Git 提交中的生产源码。

## 如何比较改动前后

1. 在改动前保存基线提交号。先复现问题，登记测试窗初态和预期结果。
2. 在隔离副本中测试候选提交。用相同输入，从目标应用独立读取终态和次数。保留失败、拒绝和超时。
3. 只把这两版记录交给回放。每条记录的 build 必须匹配传入的版本。用新的输出目录保存每轮证据。

```sh
# BASE 是本次重构前保存的完整提交号。CASES 和 EVENTS 是本次的两份观察文件。
CANDIDATE=$(git rev-parse HEAD)
node scripts/verification/skydive.mjs replay "$CASES" "$BASE" "$CANDIDATE" "$EVENTS"
node scripts/verification/skydive.mjs progress "$CANDIDATE"
```

回放覆盖滚动、标签、搜索和持续按键。文件格式见[原始记录](../benchmark/live-outcomes.md)和[功能地图](../../.cursor/skills/verify-skydive/features/README.md)中的补充字段。回复、工作流、计算和转交还需要独立核对最终结果。

| 想回答的问题           | 用哪个命令        | 结果边界                                                                                |
| ---------------------- | ----------------- | --------------------------------------------------------------------------------------- |
| 小改动有没有破坏原行为 | `smoke`、`replay` | 检查对应路径。旧样本只用于复算                                                          |
| 模型是否值得继续跑长测 | `cap`             | 17 题最低门槛。继续前还要查三个坐标样本                                                 |
| 一批旧报告在哪里失败   | `history`         | 只做诊断，不作为正式配对                                                                |
| 生产代码缩减了多少     | `progress`        | 要有完整历史。检查未计入的文件和去空白字节                                              |
| 整组速度有没有退化     | `iteration`       | 复算已冻结的配对观察。逐组报告置信区间                                                  |
| 是否满足完整验收       | `accept`          | 本地只给出资格判断。正式结果来自[独立认证](../../.github/workflows/skydive-certify.yml) |

## 固定基线与正式认证

日常回放可指定本轮基线。协议 v3 的速度基线固定为 `6cb505c`，源码基线固定为 `df8fbef`。拉取新主线不会自动移动它们。评测器改变时，先校准协议，再重测两版。

`node scripts/verification/skydive.mjs --help` 列出命令和参数。完整的冻结、采集、组装和审批步骤见[验收手册](../../.cursor/skills/verify-skydive/acceptance.md)。真实模型和桌面采集需另行准备。普通 CI 不发起采集。

退出码 0 表示所选检查通过，1 表示结果被拒，2 表示证据或运行条件不满足。检查 JSON 的 `scope`、`errors` 和 `reason`。本地输出始终保留 `accepted: false`。
