# SnowFox 自定义 GKD 订阅

独立维护的个人规则库，不复制、不同步任何第三方订阅规则。首版为空订阅。

## 手机导入

在 GKD 的订阅页面添加以下地址：

```text
https://raw.githubusercontent.com/xsnowfox/GKD-Subscription/main/dist/gkd.json5
```

订阅 ID 固定为 183210609，版本号为正整数。版本增加时 GKD 可检查更新（依赖手机设置及网络）。保留甘霖等其他订阅时，请避免同时启用相互冲突的规则。

## 添加规则

- 在 `rules/apps/` 下创建以 Android 包名命名的 `.json5` 文件，每个文件包含一个应用的 id、可选 name 和 groups。
- 每个组必须有稳定的整数 key、name、明确的 enable 与 rules 数组；每条规则使用稳定 key 和非空 matches。未真机验证的组建议 `enable: false`。
- 保持已有 key 不变，不重用已删除规则的 key；优先用明确且范围小的选择器，限制 Activity 和版本范围，避免无意的操作。
- 仅提交脱敏后的必要信息。原始快照可能含聊天、账号、订单、通知等，请不要直接上传到公开仓库。
- 规则提交后由 GitHub Actions 自动校验及发布；也可在 Actions 中手工运行。

官方参考：[订阅格式](https://gkd.li/guide/subscription)、[配置 API](https://gkd.li/api/interfaces/rawsubscription)、[选择器](https://gkd.li/guide/selector)。

## 本地开发（Node.js 24+）

```sh
npm ci
npm run check
npm test
npm run build
```

构建器按包名排序，比较规范化的订阅内容，仅在内容变化时递增版本。检查包名、组和规则 key、组内重复规则、JSON5 格式，并调用 GKD 官方工具校验选择器、重复项等。静态校验不能证明页面实际命中或不存在跨组语义冲突，需真机测试。首期仅支持按应用维护规则。

## 发布与回退

- `dist/gkd.json5` 是固定订阅地址对应的发布文件，`dist/gkd.version.json5` 是快速版本检查文件。
- `CHANGELOG.md` 记录每个版本的应用变化；GitHub Release 与 Git 标签保留历史。
- 主分支变更后先校验、测试，再生成发布文件。失败不推送新的发布文件；推送使用非强制模式，避免覆盖并行修改。
- 不要手工修改发布文件或降低版本号。回退时恢复目标旧版的规则源文件，再正常构建，生成更大的版本号，让手机能自动更新至回退后的内容。
- 若发布标签步骤失败，可手工重新运行工作流，不会无故增加版本。

公开仓库不包含第三方规则，项目未指定开放源代码许可证。
