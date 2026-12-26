## 变更内容

- 

## 关联 issue

- Closes #

## 验证

- [ ] `npm run verify` 通过
- [ ] `npm run test:e2e` 通过
- [ ] 已运行 `npm run package` 并确认 ZIP 根目录包含 `manifest.json`
- [ ] 涉及 DataRoost 同步时已在真实测试环境运行 `DR_TOKEN_FILE=... npm run test:sync`（或在下方说明未运行原因）

实际运行的命令与结果：

```text

```

## 检查清单

- [ ] 运行时没有引入新依赖、远程代码、`eval` / `new Function` / `setInterval` 或内联脚本
- [ ] Popup / Options 仍只通过消息与后台通信，没有导入 SDK 或直接写业务状态
- [ ] 新增/修改的权限保持最小化，并在 README 与 docs/dataroost.md 中更新说明（如有）
- [ ] 没有提交 Token、密码、真实任务数据或含敏感值的日志
- [ ] 已更新测试、CHANGELOG 与相关文档（如有必要）
