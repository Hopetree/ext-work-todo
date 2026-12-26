# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.0.x | ✅ |
| < 1.0 | ❌ |

## Reporting a vulnerability

请不要在公开 issue、讨论区或 PR 中披露安全问题或真实凭据。

- 仓库启用 GitHub 后，请通过 **Security → Report a vulnerability** 私下提交 GitHub Security Advisory。
- 报告中请包含：受影响版本、浏览器与操作系统、复现步骤、影响说明，以及（如有）最小化的概念验证。
- **不要**附带真实的 DataRoost 管理密码、客户端 Token、`chrome.storage.local` 完整导出、个人任务数据或生产服务地址。请使用一次性测试 Token 与合成数据。

维护者会尽快确认收到报告，并在修复发布后致谢（除非你希望匿名）。

## Security model and scope

- 扩展不包含遥测、统计或与 TODO / DataRoost 同步无关的网络请求；未配置 DataRoost 时不发起网络请求。
- 运行时无远程代码：所有脚本随扩展打包，扩展页面 CSP 仅允许 `'self'`，禁止 `eval` / `new Function`。
- Token 仅应存放在 `chrome.storage.local` 的 `ext-work-todo:dataroost:config` 键中。**该键中的 Token 为明文**，这是 Service Worker 在浏览器重启后被唤醒时向 DataRoost 认证所必需的；请依赖操作系统账户与浏览器配置文件权限保护本机数据，并在不再使用时于 DataRoost 管理台吊销 Token。
- Token 不得出现在页面 DOM、状态摘要、控制台日志、同步问题列表、CSV 导出、仓库文件或测试日志中。
- 自定义 DataRoost 地址只能是 origin；非本机 HTTP 会在设置页给出明文传输警告。生产环境应使用 HTTPS 或受信任的本机回环地址。
- 所有用户提供的标题、备注、列表名和冲突副本内容均通过 DOM API（`textContent`）渲染；CSV 导出对以 `= + - @` 开头的文本做公式注入防护。

### Out of scope

- 已 root / 已解锁设备上的恶意本地程序读取浏览器配置文件。
- DataRoost 服务端自身的漏洞（请向 DataRoost 维护者报告）。
- 浏览器 0-day 或 Chromium 本身的问题。
- 用户将 Token 粘贴到公开渠道导致的泄漏。
- 非官方构建或被修改过的扩展包。

## 发布与供应链

- 运行时唯一第三方代码是随包携带的 DataRoost Sync SDK 0.2.0（MIT）；其 SHA-256 在 `scripts/validate.mjs` 中固定校验。
- CI 使用 `npm ci` 与锁文件；开发依赖仅包括 ESLint、Playwright（及其官方子依赖），均不进入发布 ZIP。
- 发布 ZIP 由 `scripts/package.py` 只读收集运行时白名单文件生成，并在打包后重新打开校验根目录 `manifest.json` 与禁止目录。
- GitHub Release 任务仅在 `v*` tag 时运行，且先校验 tag 与 `manifest.json` 版本一致，再申请 `contents: write` 权限。
