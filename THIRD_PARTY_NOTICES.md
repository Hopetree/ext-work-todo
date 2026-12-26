# Third-Party Notices

`ext-work-todo` 本身以 MIT License 发布（见 [LICENSE](LICENSE)）。以下第三方组件随项目使用或分发。

## Bundled in the release ZIP

### DataRoost Sync SDK 0.2.0

- 文件：`vendor/dataroost-sync.esm.js`
- 项目地址：<https://github.com/Hopetree/dataroost>
- 许可证：MIT
- 版权：Copyright (c) 2026 DataRoost contributors
- 来源：DataRoost 前端构建产物 `server/dataroost/web/sdk/dataroost-sync.esm.js`（未修改）
- SHA-256：`ce2443612e74a58e20d10c00afc6722d18e222d5b7446c063f9e678dd07c55e5`
- 许可证全文：`vendor/dataroost-sync.LICENSE`

```text
MIT License

Copyright (c) 2026 DataRoost contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Development-only dependencies

以下依赖仅用于开发、测试与打包，不包含在发布 ZIP 中。确切版本锁定在 `package-lock.json`。

| 包 | 用途 | 许可证 |
| --- | --- | --- |
| `eslint`、`@eslint/js` | 静态检查 | MIT |
| `globals` | ESLint 环境全局变量定义 | MIT |
| `@playwright/test`（含 `playwright`、`playwright-core`） | 真实浏览器端到端与同步测试 | Apache-2.0 |

`scripts/package.py` 仅使用 Python 标准库；运行扩展不依赖任何 npm 包。
