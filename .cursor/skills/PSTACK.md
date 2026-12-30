# 本项目的 pstack

来自 [Lauren Tan 的 pstack](https://github.com/cursor/plugins/tree/21a2ea88a5d73022a8f8079f6a710399e343113b/pstack)。上游版本固定在 `21a2ea88a5d73022a8f8079f6a710399e343113b`。保留 [MIT 许可](PSTACK-LICENSE)。

本仓库只引入验证所需的三个上游技能。生成与维护技能保留上游正文。为通过格式检查，只调整说明字段的引号。示例中的 Notes 属于上游样例。项目实际操作入口是 [verify-skydive](verify-skydive/SKILL.md)。Codex 从 [.agents](../../.agents/skills/verify-skydive/SKILL.md) 读取同一份操作说明。

- [生成技能](create-verification-skill/SKILL.md)用于建立新的可控界面。
- [分步验证](principle-sequence-verifiable-units/SKILL.md)要求先跑基线，再评估一项改动。
- [维护技能](maintain-verification-skill/SKILL.md)用于修正失效步骤。遵守当前用户的授权范围。

采用[第一篇](https://x.com/poteto/article/2094457600259842065?lang=en)的命令行工具和功能地图。采用[第二篇](https://x.com/poteto/status/2097732320606507506)的调查与实验顺序。

1. 用自己的话写出用户要看到的结果。列出受影响的入口。
2. 查当前实现、引入它的提交和失败记录。先复现一次失败。
3. 给两个候选做法使用同一份输入。写出能推翻各自的观测。
4. 选择实际通过的最小改动。保留前后证据及反例。未证实的假设留在方案中。
5. 修改交互后维护功能地图。修改判定规则时先补失败样本。升级上游时比对版本、引用和许可，再重跑验证。

没有修改全局设置。没有安装整套编排器。没有启用自动发版、定时任务或自动提交。
