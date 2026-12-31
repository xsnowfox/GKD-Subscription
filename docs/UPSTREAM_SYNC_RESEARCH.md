# 多上游同步研究（2026-12-31）

## 当前状态

本文件记录候选上游与实现方案。此时尚未把任何第三方订阅规则并入本仓库；当前发布仍只有用户自己的比亚迪规则。确认上游后再启用同步。

## 候选上游审查

| 来源 | 可见版本与维护情况 | 许可证/声明 | 结论 |
|---|---|---|---|
| [Lin-arm/GKD_subscription](https://github.com/Lin-arm/GKD_subscription) | README 当前显示 v673；工作流每天北京时间 02:30 后检查，实际发布时间可能变化 | GitHub 未识别到许可证，也没有 LICENSE 文件；README 写明“仅供学习交流”，并限制在国内平台传播 | 不复制、不并入公开订阅；只可查看其公开更新和规则问题，不下载留存 |
| [ganlinte/GKD-subscription](https://github.com/ganlinte/GKD-subscription) | v72；约 610 个应用、1389 个规则组；作者称随缘更新 | 仓库有 MIT LICENSE | 可作为候选上游，保留 MIT 声明与来源信息 |
| [MengNianxiaoyao/gkd-subscription](https://github.com/MengNianxiaoyao/gkd-subscription) | v79；约 285 个应用、870 个规则组；README 称为作者自用订阅 | 发布包 package.json 声明 MIT；建议通过该 npm 包及其许可证元数据同步，不直接把仓库视为有 GitHub LICENSE | 可作为候选上游，需保留包版本、完整性哈希及 MIT 署名 |
| [aoguai/subscription](https://github.com/aoguai/subscription) | v185；README 表示目前所有规则暂时停止维护 | GitHub 标记 GPL-3.0 | 许可证可识别，但引入会影响组合产物的授权与分发说明；暂不列入第一批 |
| [AIsouler/GKD_subscription](https://github.com/AIsouler/GKD_subscription) | 已归档 | GitHub 未显示许可证 | 不作为同步源 |
| [gkd-kit/subscription](https://github.com/gkd-kit/subscription) | 官方旧订阅，2024-04-19 已归档 | 旧规则基线 | 不作为持续更新源 |

## 推荐的第一批来源

如启用多上游，先纳入 **甘霖 v72** 和 **梦念逍遥 v79** 两个 MIT 发布包。两者都能提供可追踪版本；但甘霖近期更新较少，所以它更像补充覆盖源，不能假设它会持续带来新规则。Lin-arm 更新更频繁，但其仓库许可证及传播声明不适合自动复制到本仓库。

## 维护方式

用户无需安装 Node.js、下载项目或本地跑同步脚本。

1. GitHub Actions 按北京时间每日检查第一批来源的最新发布包。使用发布包中的 `dist/gkd.json5`，记录版本、下载地址和完整性哈希，不执行上游构建脚本。
2. 下载失败、许可证元数据不符或 JSON5/订阅校验失败时，保留上一版，不覆盖发布文件。
3. 生成来源级差异报告和候选更新 PR。报告包含新增、修改、删除应用与规则组，以及规则数变化。
4. 由我检查变化、重复规则、默认启用状态和与自定义规则的冲突，再通过现有 GKD 官方校验器和项目 CI。
5. 通过检查后才合并并发布；订阅版本只在内容变化时递增。更新日志保留每个上游的包版本和本次合并摘要。

## 合并原则

- 保留自定义规则作为最高优先级；上游更新不能覆盖个人规则。
- 以 Android 包名聚合应用；规则组不能只按名称盲目合并。先计算包括 matches、excludeMatches、action、Activity、版本范围等字段的语义指纹。
- 完全重复的规则只保留一份；冲突或相似但不相同的规则交给人工审核，不自动折叠。
- 合并规则组时必须重映射 key、preKeys、actionCdKey、actionMaximumKey 等引用；不能只重排 key。无法安全重映射的组不合并。
- 新同步的规则组默认关闭，除非经过明确风险审查；个人自定义签到组状态保持独立。
- 记录来源到组/规则的映射，便于上游删除规则后追溯清理。

## 暂不自动发布未经审核的上游规则

订阅规则会自动点击屏幕。上游变化可能让选择器匹配到不同控件。因此首期采用“定时拉取、校验、生成候选变更，审核后发布”，而不是上游一有变动就直接推送到手机。

正式启用前需要确认第一批来源及组合产物的许可证说明。