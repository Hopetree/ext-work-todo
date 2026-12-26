# Contributing to ext-work-todo

感谢愿意改进 `ext-work-todo`。提交改动前请阅读以下约定。

## 开发环境

- Node.js ≥ 22（CI 使用 Node 22）
- Python 3（仅用于打包脚本，使用标准库）
- Chromium / Chrome ≥ 120；测试使用 Playwright 自带的 Chromium
- macOS / Linux / Windows 均可，CI 在 Ubuntu 上运行

```bash
npm ci
npx playwright install chromium
npm run verify       # lint + unit + validate
npm run test:e2e     # 真实扩展端到端测试
npm run package      # dist/ext-work-todo-v<version>.zip + dist/ext-work-todo/（每次清空重建）
```

如果 Playwright 官方 CDN 下载缓慢，可以设置镜像后再安装浏览器，例如：

```bash
PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright npx playwright install chromium
```

## 代码约定

- 运行时只使用原生 HTML / CSS / ES Modules；**不要引入运行时 npm 依赖、打包器或远程脚本**。新增开发依赖必须与 MIT 兼容，并同步更新 `THIRD_PARTY_NOTICES.md`。
- 业务规则集中在 `src/domain.js`（纯函数，必须有单元测试）；DataRoost 配置校验在 `src/config.js`；待投影与重建逻辑在 `src/sync-core.js`。
- **SDK 只能出现在 `background.js` 与 `vendor/`**。Popup / Options 只能通过 `chrome.runtime.sendMessage` 与后台通信；不要从页面调用 `createClient` / `createSyncedStorage` / `createExtensionSync`，也不要直接写入业务状态。
- 所有业务写入由后台串行队列处理；需要持久化的修改必须同时落盘 `pendingOps`，再尝试投影到 SDK。
- 不使用 `eval`、`new Function`、内联脚本、内联事件属性或 `setInterval`。用户可见文本通过 DOM API / `textContent` 写入，禁止把用户内容拼进 `innerHTML`。
- 不记录 Token、Authorization 头或完整配置到控制台；错误信息在进入状态前必须清理敏感值。
- 新增权限前请先讨论：优先通过可选主机权限按精确 origin 申请；不得添加遥测或与功能无关的网络访问。
- 格式：2 空格缩进、无分号、单引号（JS）；Python 4 空格；UTF-8、LF。遵守 `.editorconfig`。
- 提交信息使用 Conventional Commits 风格，例如 `feat: ...`、`fix: ...`、`test: ...`、`docs: ...`、`ci: ...`。

## 数据与兼容性

- `manifest.json` 的 `version` 是唯一版本来源；`package.json` 不维护版本号。发布包名与 tag 都从 manifest 推导。
- `npm run package` 每次构建前自动递增 patch 版本；`--bump minor|major` 可指定级别；`--no-bump` / `npm run package:current` 用于按当前版本重建（CI 与 tag 发布必须使用 `--no-bump`，保证产物与已提交版本及 tag 一致）。
- 修改存储结构或同步文档结构时必须提升 `schemaVersion` 并提供迁移；目前仅有 schema version 1。
- 修改同步行为时请同步更新 `docs/dataroost.md` 的验证清单与 `tests/sync/run.mjs`。

## 升级 DataRoost SDK

1. 从 DataRoost 构建产物复制 `dataroost-sync.esm.js` 与许可证到 `vendor/`（许可证命名为 `dataroost-sync.LICENSE`）。
2. 更新 `THIRD_PARTY_NOTICES.md` 中的版本与版权信息。
3. 更新 `scripts/validate.mjs` 中固定的 SHA-256 校验值。
4. 在具备真实 DataRoost 服务的环境中运行 `DR_TOKEN_FILE=... npm run test:sync`，并在 `--auth-only` 模式验证被吊销 Token 的提示。

## 测试要求

- 修复缺陷时先补能复现的单元或 E2E 测试。
- 改动 UI 时更新或新增 `tests/e2e/app.spec.mjs` 中对应的真实浏览器断言。
- 提交 PR 前确保以下命令通过：

```bash
npm run verify
npm run test:e2e
npm run package       # 会递增版本；仅需验证当前版本时用 npm run package:current
```

- `npm run test:sync` 会清空测试 Token 可访问的两个集合中的记录；只允许在专用测试数据上运行，并在说明中写明实际结果。没有真实 DataRoost 环境时，不要声称同步测试已通过。

## 发布流程（维护者）

1. 更新 `CHANGELOG.md`。运行 `npm run package`：脚本会先把 `manifest.json` 的 patch 版本加一，再构建新版本 ZIP 与无版本号解压目录；需要 minor / major 时使用 `python3 scripts/package.py --bump minor` / `--bump major`。只想按当前版本重建时使用 `npm run package:current`。
2. 运行 `npm run verify` 与 `npm run test:e2e`，确认 `dist/ext-work-todo-v<version>.zip` 根目录存在 `manifest.json`，且 `dist/ext-work-todo/` 已刷新并与 ZIP 内容一致；`dist/` 中只保留当前版本 ZIP。
3. 确认无误后提交本次代码与 `manifest.json` 的版本变更（构建脚本不会自动提交）。
4. 创建带注释 tag：`git tag -a v<version> -m "v<version>"`，推送提交与 tag。
5. GitHub Actions 使用 `python3 scripts/package.py --no-bump` 按已提交的 manifest 版本重新运行校验与测试、打包并上传 artifact；`v*` tag 还会校验 tag 与 manifest 版本一致，创建 Release 并附上 ZIP。

## 行为准则与安全

参与项目即表示同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 issue 中粘贴 Token、密码或真实数据。

## 许可

提交贡献即表示你同意以 [MIT License](LICENSE) 授权你的贡献。
