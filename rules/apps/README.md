# 应用规则目录

每个应用一个 JSON5 文件，文件名为 Android 包名。此目录保存个人维护规则，例如比亚迪每日签到。

规则组与规则都必须使用稳定的非负整数 key；个人规则组必须明确 enable。保持已发布 key 不变，不重用已删除 key。
上游规则由 upstreams/cache/ 和脚本合并生成，不要复制到此目录。上游冲突查看 upstreams/conflicts.md。

请参阅根 README 及 GKD 文档。不要提交原始快照或个人信息。
