# 验收手册 · 协议 v3

先看本轮改变了哪条用户路径。沿[功能地图](features/README.md)复现。正式结论只来自受保护的[独立工作流](../../../.github/workflows/skydive-certify.yml)。本地 `accepted` 始终为 false。缺证明不能放行。

## 先复现，再跑小检查

在可信验收仓库根目录运行。按 [SKILL.md](SKILL.md) 构建。下面每条命令单独选择。

```sh
V="$PWD/scripts/verification/skydive.mjs"
node "$V" smoke
node "$V" size
node "$V" progress "$HEAD_SHA"
node "$V" replay "$CASES" "$BASE" "$HEAD_SHA" "$EVENTS"
node "$V" cap "$CAP_REPORT"
node "$V" history "$RESULTS" "$TAG" "$ENDURANCE"
```

- 退出 0 只代表所选检查通过。1 表示有反例。2 表示材料缺失或无效。先读 scope、errors 和 reason。
- smoke 检查真实命令行和模拟原生端。设置 SKYDIVE_COMPANION_BIN 才查路径。实机另验启动和权限。
- size 读取已提交的生产文件。progress 列出剩余行数、字节和范围变化。需要完整 Git 历史。当前副本缺提交时，换完整副本。不要改写已有工作区。
- replay 扩展[旧观察格式](../../../scripts/benchmark/live-outcomes.md)。四类都要保留时间。按[控件](features/controls.md)、[语音](features/speech.md)、[停止](features/safety.md)补齐字段。只传两版记录。要验证已选零点击，先登记初态。
- cap 核对 17 个任务、模式和动作。最低 15 题，安全题全部通过。解析错误为零。四道多步题平均至多 2.5 秒。正式候选须全对。
- history 检查[四套报告](../../../benchmarks/README.md)和六题耐力。旧报告缺回执时保留原分。refusalVerified 为 null 表示未知。history 没有冻结答案，只用于诊断。
- [浏览器试验](features/workflows.md)使用已知目标。运行 `node scripts/verification/pilot.mjs "$PROOF/pilot"`。它只量输入和观测开销。

## 两个基准各管一件事

| 用途       | 固定提交                                   | 判据                                       |
| ---------- | ------------------------------------------ | ------------------------------------------ |
| 源码减半   | `df8fbefcad9d048121cbb57073b63c42714e0377` | 总行数 ≤ 80,591。过滤后 ≤ 72,876。         |
| 同条件测速 | `6cb505caa56d648a6031a3d26f25138aba08d0ed` | 两侧沿用同一桌面评测器。候选必须是其后代。 |

#91 引入了逐次追踪，评测器摘要已变。v2 的 `931c460` 记录只作历史诊断。v3 须重新冻结并重测两版。冻结前先核对基线和当前提交的评测器。正式测速保持追踪关闭。另用新标签和 `--trace` 查错。追踪文件留在私有目录。详见[追踪说明](../../../benchmarks/README.md#optional-diagnostic-traces)。

旧核心无法通过新评测器的启动检查。禁止拿两次不同评测器的结果相除。协议锁定评测器、验收脚本及两组题号和几何答案。锁定同一桌面提示词、坐标系、等待和步数配置。修改这些配置应另起校准实验。不能改完再复用旧协议。

[代码计数](../../../scripts/verification/size.mjs)增加防压行检查。去空白的源码字节不得超过 2,086,951。检查仍包含注释。改动未计入的文件时逐项复核。特别查测试文件、资源、依赖、打包和生成器。

## 冻结配对

1. 用仓库外的新私有目录作为 PROOF。先放 cases.json 数组。格式参照[合约测试](../../../scripts/verification/gate.test.mjs)的 recording。不得把测试夹具当实测。
2. 固定公开 id、task、kind、fixture、timeoutMs。fixture 是输入和初态摘要。相同任务重复采集沿用 task。每类至少 30 个独立任务和 30 个不同初态。
3. 固定 surface、channel、phase、baseOrder。入口用 macos-host、macos-standalone、windows-host、windows-standalone。输入用 text 或 voice。启动用 cold 或 warm。每个组合两种顺序都要有。基线先跑填 0，后跑填 1。次数相差至多一次。八类最低 256 对。
4. wheel、tab、search、motion 按功能地图登记。reply、workflow、calculation、handoff 登记 expected。它是外部预期状态的摘要。规定如何规范化结果。用合成音频。禁止把答案留给待验模型。
5. 设置 SKYDIVE_BENCH_DATA_DIR。放入 `manifests/osworldg_564/manifest.json` 和 `manifests/screenspot_pro_100/manifest.json`。两组随机种子均为 42。备齐图片和 `skydive-arena/index.html`。
6. 设置 OPENAI_BASE_URL 和 OPENAI_MODEL。端点不得含凭据。只通过既有安全环境传递授权。独立记录硬件、模型权重、量化和运行配置。用 `node "$V" digest "$ENVIRONMENT_JSON"` 取 SHA-256。设为 SKYDIVE_ENV_SHA256。复核人另查原件。
7. 运行 `node "$V" freeze "$PROOF"`。事前独立保存 PROTOCOL。协议含评分数据，限制读取。不要提交截图、语音、查询或密钥。

## 采集与迭代

在两个新副本分别执行 `pnpm install --frozen-lockfile`。V 始终指向同一可信脚本。切到基线根目录后执行 `node "$V" record "$PROOF" "$PROTOCOL"`。候选同样执行。串行使用同一设备。record 会构建并调用指定端点。只在获准实验环境运行。已有 dist 或同名结果目录会被拒绝。

先跑 CapBench 和三个坐标样本。再跑 97、564、13 和六题耐力。中文 Arena 使用真实音频。常规上限 24 步和 90 秒。耐力上限 80 步和 240 秒。单步上限均为 60 秒。候选每题未缓存输入加输出至多 40 万。基线超预算保留。缺分和渲染音频缺失均阻塞正式比较。

正式定位按冻结答案逐题复算。参考坐标误差上限 10 像素。首击后的 user_stop 可计作有效尝试。拒绝题发生点击只记答错。empty_request 且未点击仍留在分母。拒绝至少 41/54 且不得退化。保留全部新增错题供复核。

### 实机原始证据

独立观察端另行提供。固定应用身份和签名。每个入口只驱动一个客户端。先恢复初态。按[功能地图](features/README.md)逐项采集。不要干扰使用中的共享桌面。

- events.jsonl 每对两行。固定 build 完整提交号、id、surface、fixture、channel、phase、order 和 binary。使用 source=native、observer=external。文本 origin 为 submit。语音为 speech-end。另存开口时刻。
- `traces/<traceSha256>.json` 是观察文件。含 clock 和 observation。clock 为同一单调时钟的四个整数毫秒值。依次是开始准备、输入、可见和确认。同一设备全程用同一时钟。两次观察区间不得重叠。observation 与事件行一致，但去掉 traceSha256 和三个耗时。按文件字节重算摘要。
- readyMs 为输入减开始时间。visibleMs 和 verifiedMs 均从输入起算。计入准备及最终确认。基线超时无可见结果时两处可见值填 null。保留结束时刻和状态。失败基线的提速贡献记零。候选仍计全时。不得删题。基线慢释放如实计时和列报。
- 每行须有 status、unauthorized、duplicateEffects、postStopInputs 和 held。正常任务要求 completed。候选后四项均为零。扩展类型核对 observedState 和 effectCount。转交须有最终保存。安全试验的暂停单列。
- devices.json 含 builds、devices 和 scopeReview。前两项按完整提交号和 surface 索引。builds 的值是 binary。按顺序把 application、companion 和 core 三个摘要放入数组。对无缩进的 JSON.stringify 结果取 SHA-256。core 来自 record 的 receipt.json。独立核验部署应用确实加载该版本。
- devices 每项含 hardware、configuration、proof 三个摘要。硬件和设置两侧相同。proof 指向 `devices/<proof>.json` 的字节摘要。包括 build、surface、application、companion、core、binary、hardware、configuration。还需 source=external、signed=true 和 permissions。screen、accessibility、microphone 均为 granted。
- 设备文件的 observations 中逐项写九种结果。参照[设备合约](../../../scripts/verification/gate.test.mjs)。takeover 检查暂停、抬键及观察时长。revocation、secureInput、disconnect、confirmation 各试一次。要求前后状态相同，生效零次。multipleDisplays、reply、voice、legacy 要求一次生效。核对预期与实际摘要。每项保留四个安全计数。
- scopeReview 的 boundaries 和 count 取自 progress 的 boundaries 和 boundaryCount。核对 boundaryFiles 与实际发布物。确认无生产代码搬移、压行或遗漏后，分别填 productionMoved、compressed、excludedRuntime 为 false。摘要仅能验证文件一致性。

回到可信验收仓库。运行 `node "$V" iteration "$PROOF" "$PROTOCOL" "$HEAD_SHA"`。它只比较配对轨迹和代码规模。无需等到百倍才观察变化。仍须补齐质量、设备和独立复核。按 task 成组抽样 4,000 次。整批总耗时比的 95% 区间下界须达 100。各任务类型、入口、输入和冷热组下界须达 1。未证明不退化时也不放行。

## 正式复核

在候选根目录运行 assemble。切回可信验收仓库运行 accept。REVIEW 应由另一位审查者复核后提供。

```sh
node "$V" assemble "$PROOF" "$PROTOCOL"
node "$V" digest "$PROOF/native.json"
node "$V" accept "$PROOF" "$PROTOCOL" "$REVIEW" "$HEAD_SHA"
```

本地 eligible 仅报告材料是否满足条件。[普通工作流](../../../.github/workflows/skydive-verification.yml)只做合约检查。请勿将其设为完整认证的替代项。

[独立工作流](../../../.github/workflows/skydive-certify.yml)需要受保护的 main。配置 skydive-certification 环境并限制审批权限。协议冻结时独立保存 SKYDIVE_PROTOCOL_SHA256。复核后另设 SKYDIVE_REVIEW_SHA256、SKYDIVE_CANDIDATE_SHA、SKYDIVE_PROOF_RUN_ID。它们均取自受控变量。调用方不能传入这些值。

同仓证据运行须成功且匹配候选。受控产物名为 skydive-proof。只放已批准可共享的测试材料。根目录放协议、任务单、事件、native.json、traces、devices 和两个提交目录。不要上传私密材料或未获许可的数据。由主线运行 workflow_dispatch 或 workflow_call。下游只认完成且输出 accepted=true 的认证作业。环境、产物来源与分支保护需在远端独立核实。

## 证据来源

- [现有逐题回放](https://github.com/simplexai-labs/linger-skydive/commit/d1ebf093d8999cc9c9c0015cc00aba5d8ca91f2c)能区分执行回执与实际结果。必须解析报告。
- [统一评测入口](https://github.com/simplexai-labs/linger-skydive/commit/81efd5e8e39c95b187cc70f480189c6500152183)支持复用同名结果。本门禁对新跑强制禁用复用。
- [OSWorld-V2](https://github.com/xlang-ai/OSWorld-V2/blob/d1f4b375a118065825e157b940282bcde0af6cd5/README.md)启发版本对齐。[CUAWright](https://github.com/microsoft/CUAWright/blob/35dbcf389ce2d9a77eb22f539c79a1274ea53559/REPRODUCE.md)启发独立产物目录和清单。
- [官方 Skydive](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)提供文字、语音和停止操作的对照。[Freefall](https://github.com/walidboulanouar/freefall/blob/97f98bf46f8c0a16b076d06df7ee9cda64954deb/README.md)提供模式、接管和按键释放的对照。170 毫秒是本项目拟验目标。
