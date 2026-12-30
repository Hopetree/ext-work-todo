# Work Todo

**Work Todo** 是一个本地优先的 Manifest V3 浏览器扩展：在一个紧凑的 Popup 中管理多个任务列表、任务进度、归档与周报，并可选接入 [DataRoost](https://github.com/Hopetree/dataroost) 完成多端双向同步。仓库与目录名、发布包标识、存储键和同步集合标识保持 `ext-work-todo`，扩展显示名为 **Work Todo**。

- **本地优先**：不配置 DataRoost 也能完整使用全部 TODO 功能。
- **运行时零依赖**：原生 HTML / CSS / ES Modules，不需要打包或编译即可加载。
- **DataRoost 同步**：同步逻辑、`chrome.alarms` 与 SDK 客户端全部位于后台 Service Worker；Popup 与 Options 只通过 `chrome.runtime.sendMessage` 与后台通信。
- **开源**：MIT License。

![Work Todo Popup](docs/screenshots/popup.png)

## 功能

- **列表管理**：创建、切换、重命名、删除多个列表；删除列表时，其下任务自动归档而不是永久删除；列表可拖拽排序（聚焦把手后也可用 `Alt + ↑/↓`），顺序自动保存。
- **新建任务**：在当前列表输入标题回车创建；默认优先级来自设置项（高 / 中 / 低），默认截止日期为当周周五；新任务排在当前分组最前。
- **Popup 显示名称**：Popup 顶部项目名称可配置，默认“工作待办”；在设置页“偏好设置”中修改（1–40 字符，自动合并多余空白），仅影响 Popup 显示与页面标题，不改变扩展名称（Work Todo）、发布包名或同步集合名；作为 `projectName` 键值随 DataRoost 的 settings 集合同步。
- **编辑任务**：标题、所属列表、优先级、截止日期、标签、备注与进度；移动任务到其他列表时放在目标列表最前。
- **进度与完成**：任务列表中直接拖动进度滑块（以 5% 为最小步进，也支持 `Home/End` 与方向键）即可修改进度；编辑对话框中的进度滑块同样按 5% 变动，右侧数字输入框仍可精确输入 0–100 的整数百分比；进度调到 100 自动标记完成，调低自动恢复未完成；完成勾选设为 100%，取消完成设为 0%。进度按区间变色：0% 未开始（灰）、1–30% 起步（珊瑚红）、31–70% 推进中（琥珀）、71–99% 接近完成（蓝）、100% 已完成（翠绿）。
- **挂起**：可挂起或取消挂起；挂起任务排在同组未挂起任务之后，且不进入周报。
- **任务排序**：严格按 `未完成 → 未挂起 → 手动顺序 → 优先级高到低 → 更新时间倒序` 排列。拖拽只在同一“完成 / 挂起”分组内生效；跨分组请切换完成或挂起状态。
- **归档管理**：集中查看所有归档任务，支持搜索、按列表筛选、单条/批量还原（可选择还原到哪个列表）、单条/批量永久删除，以及导出当前筛选结果为 CSV。
- **搜索与筛选**：搜索实时匹配标题和备注；按优先级、完成状态、归档状态、挂起状态、标签（多选取交集）组合筛选，默认只显示未归档任务，可一键清除全部条件。
- **周报**：按列表分组生成“本周工作”纯文本（不使用 Markdown），不包含已归档和已挂起任务；可编辑、重新生成并一键复制。草稿会保存并同步。
- **JSON 备份与恢复**：Options 页“数据备份（JSON）”可导出全部业务数据（列表、任务含归档、设置）为 `ext-work-todo-backup-YYYY-MM-DD.json`；导入经格式校验与确认后整体替换当前本地业务数据，不依赖 DataRoost。备份不包含 DataRoost 地址、Token、同步队列、冲突副本或问题列表；若已配置 DataRoost，导入产生的差异会进入同步队列。上限：10 MB、1000 个列表、20000 个任务。
- **DataRoost 同步**：见 [docs/dataroost.md](docs/dataroost.md)。Options 页按标签页组织为“偏好设置 / 数据备份 / 同步状态 / 连接配置”，支持 `#<tab>` 定位（如 `options.html#connection`）与键盘左右方向键切换；“同步状态”页提供定时同步次数、上次同步时间与触发方式、上次定时触发、同步间隔、暗色诊断信息区、立即同步 / 刷新状态，并在下方集中展示冲突副本与同步问题。定时同步次数与上次触发时间只保存在本地状态中用于展示，不会写入或推送任何心跳/诊断记录；无业务变更时周期同步只拉取远端变化，不产生服务端写入。支持首次接入冲突选择、冲突副本处理、离线队列、Token 失效提示与权限缺失降级。

## 安装

### 使用 Release 包

1. 从 GitHub Releases 下载 `ext-work-todo-v<version>.zip`。
2. 解压到一个固定目录（压缩包根目录就是 `manifest.json`）。
3. 打开 Chromium 系浏览器（Chrome / Edge，版本 ≥ 120）的 `chrome://extensions`，开启“开发者模式”。
4. 点击“加载已解压的扩展程序”，选择解压后的目录。
5. 点击工具栏图标即可打开 Popup；首次安装会自动打开设置页引导配置（不配置也可直接使用）。

### 从源码加载

仓库根目录本身就是可加载的扩展目录，无需构建：

1. 克隆仓库。
2. 在 `chrome://extensions` 中选择“加载已解压的扩展程序”，选中仓库根目录。

### 加载最新构建目录（无版本号）

```bash
npm run package
```

`dist/ext-work-todo/` 是**当前版本的无版本号解压目录**，每次 `npm run package` 都会先清空再按运行时白名单重新生成。**每次本地构建前会自动把 `manifest.json` 的 patch 版本加一**（例如 `1.0.0 → 1.0.1`），然后生成带新版本的 `dist/ext-work-todo-v<version>.zip` 并清理 `dist/` 中旧版本的 ZIP；`dist/ext-work-todo/` 内的 `manifest.json`、Options 版本徽标也随之为新版本。

```bash
npm run package                          # 自动 patch +1 后构建（默认）
python3 scripts/package.py --bump minor  # 自动 minor +1（1.0.1 → 1.1.0）后构建
npm run package:current                  # 不递增版本，按当前 manifest 版本重建
```

在 `chrome://extensions` 中直接选择 `dist/ext-work-todo` 即可加载（扩展卡片显示名称 **Work Todo**）；每次重新构建后在该扩展卡片上点击“重新加载”即可获得最新产物。构建只会递增 `manifest.json`，不会自动提交或打 tag——确认无误后请按 [CONTRIBUTING.md](CONTRIBUTING.md) 的发布流程提交并创建 `v<version>` tag。

## 使用说明

- 首次没有列表时，直接在上方输入标题回车会自动创建“收件箱”；也可以先在左侧新建列表。
- Popup 左上角默认显示“工作待办”。可在“设置 → 偏好设置 → Popup 显示名称”中修改后点击“保存名称”；保存会立即更新已打开的 Popup，并随 DataRoost 设置集合同步。名称不能为空，最多 40 个字符。
- 点击任务标题、百分比或“编辑”打开编辑对话框；勾选框切换完成状态；直接拖动任务卡片上的彩色进度滑块即可快速调整进度，右侧百分比徽标同步变色。
- 删除列表会把该列表中未归档的任务自动归档（任务不会丢失）；归档任务可在“已归档”中还原或永久删除。
- 归档页的“还原到”默认为“原列表（不可用时回默认）”：若原列表已删除，会还原到第一个活动列表；没有任何活动列表时会自动创建“收件箱”。
- 周报草稿在编辑后自动保存；点击“重新生成”会用当前任务覆盖草稿（有手动内容时会先确认）。周报为纯文本编号格式，不使用 Markdown：

  ```text
  本周工作：
  1、工作
    （1）整理同步方案 (80%)
    （2）补充 README (35%)
  2、生活
    （1）买花 (100%)
  ```

  列表按左侧顺序编号为 `1、列表名`；任务在列表下用两个空格缩进并编号为 `（1）标题 (进度%)`，进度使用半角括号。
- Popup 在 Chrome 扩展弹窗最大 600px 高度限制内压缩了纵向间距，默认视图可完整显示 4 条标准任务卡片（标题、优先级、截止日期与进度条），超过 4 条时仅在任务区域滚动。
- 备份：设置页“数据备份”标签 → “导出 JSON”下载 `ext-work-todo-backup-YYYY-MM-DD.json`；恢复时点击“导入 JSON…”选择文件，在确认框中核对数量后确认，当前本地全部列表、任务和设置将被替换（DataRoost 连接、Token 与冲突副本不受影响）。
- 顶部的同步状态胶囊与提示条会显示未配置、同步中、离线、待选择接入策略、Token 失效、权限缺失、冲突副本等情况；点击可打开设置页。“同步状态”标签展示定时同步次数、上次同步（含触发方式）、上次定时触发、同步间隔与暗色诊断信息，并可“立即同步”或“刷新状态”。
- 所有下拉框使用自定义可访问组件（非系统弹层）：支持鼠标、`↑/↓`、`Enter`、`Esc` 与首字母检索，点击外部或再次点击按钮关闭；效果见 [下拉截图](docs/screenshots/dropdown.png)。

### 默认行为与边界

| 项目 | 行为 |
| --- | --- |
| 周与默认截止日 | 周一至周日为一周；默认截止日为当周周五（本地时区）。截止日期必填。 |
| Popup 显示名称 | 默认“工作待办”；设置页可修改，去除首尾空白并合并连续空白，1–40 字符；仅影响 Popup 顶部文字与页面标题，不改变 `manifest.name`、README、发布包文件名或集合名。 |
| 新任务顺序 | 在当前列表所有任务的最小手动序号之前插入，因此在同一分组中最先显示。 |
| 优先级与手动顺序 | 按给定排序键字面实现：手动顺序优先于优先级。同一分组内手动序号唯一后，改优先级通常不会移动任务；优先级同时用于筛选、展示以及序号相同时的次级排序。 |
| 标签筛选 | 多选时要求任务同时包含所有所选标签（AND）；标签按大小写不敏感去重。 |
| 归档状态筛选 | 默认“未归档”；切到“已归档 / 全部”时主列表也会显示归档任务（只读，可还原）。 |
| 列表删除 | 软删除列表记录以保留归档任务的列表名；同名的后续列表是新的记录。 |
| 永久删除 | 仅允许删除已归档任务；活动任务必须先归档。 |
| 进度颜色区间 | 0% 未开始（灰）、1–30% 起步（珊瑚红）、31–70% 推进中（琥珀）、71–99% 接近完成（蓝）、100% 已完成（翠绿）；卡片与编辑对话框的进度滑块均以 5% 为最小步进，编辑对话框数字输入可精确到 1%；仅未归档任务可在列表中拖动，已归档任务只读展示。 |
| 周报范围 | 所有活动列表中未归档、未挂起的任务（含已完成），不受搜索和筛选影响；空列表不输出。 |
| CSV | 导出归档页当前筛选结果；UTF-8 BOM、CRLF、RFC 4180 引号转义，并对以 `= + - @` 开头的文本做公式注入防护。 |
| JSON 备份 | 导出 `format: "ext-work-todo-backup"`、`schemaVersion: 1`、`exportedAt`、`app: { name, version }` 与 `data: { lists, tasks, settings }`；导入先完整校验格式、字段、ID 唯一性、列表引用、进度/完成一致性及设置键，再经确认整体替换业务数据；非法文件不会修改任何数据。上限 10 MB、1000 个列表、20000 个任务。 |
| 文本上限 | 标题 200 字符、列表名 80 字符、备注 20000 字符、标签 20 个且每个 40 字符、周报草稿 200000 字符。 |

## DataRoost 配置摘要

DataRoost 项目地址：<https://github.com/Hopetree/dataroost>。同步机制、同步方式与各场景速查表见 [docs/dataroost.md 第 1 节](docs/dataroost.md#1-同步机制与场景速查)，完整步骤、集合模式、冲突语义与验证清单见 [docs/dataroost.md](docs/dataroost.md)。

![Work Todo Options](docs/screenshots/options.png)

1. 在 DataRoost 管理台创建（或确认已存在）两个专用集合：
   - `ext-work-todo.data`（`doc` 模式）：列表与任务文档；
   - `ext-work-todo.settings`（`kv` 模式）：默认优先级、周报草稿。
2. 在“客户端”创建一个类型为“浏览器扩展”的 Token，集合白名单只勾选上述两个集合。
3. 打开扩展设置页的“连接配置”标签，保持默认服务地址 `http://127.0.0.1:8654`（或填写实际 origin），填入 Token；周期同步间隔从下拉选择 `1` / `5` / `15` / `30` / `60` 分钟（默认 `1` 分钟），然后保存。
4. 首次接入时若本地与服务器都已有数据，扩展会停在“待选择接入策略”，必须显式选择：
   - **合并（推荐）**：保留两侧数据；同一条记录的修改冲突会生成冲突副本，不会静默覆盖；
   - **以服务器为准**：二次确认后丢弃本地同步数据并采用服务器快照。
5. 如果服务地址不是默认的 `http://127.0.0.1:8654`，保存时浏览器会请求访问该精确 origin 的主机权限；拒绝后配置不会启用，本地功能不受影响。

> `ext-work-todo.settings` 与 `ext-work-todo.data` 必须是两个不同的集合名。修改服务地址或集合名会创建新的同步命名空间，并把当前本地数据作为新连接的首批数据参与首次接入，不会删除旧集合中的服务器数据。

### DataRoost 文档资源 ID 约定

`ext-work-todo.data`（`doc` 模式）中的每个文档资源 ID 固定采用 `<类型前缀>-<唯一后缀>`，不同资源类型不得共用前缀：

| 类型（代码 `kind`） | 文档资源 ID 前缀 | 示例 |
| --- | --- | --- |
| `list`（任务列表） | `list-` | `list-<uuid>` |
| `task`（任务） | `task-` | `task-<uuid>` |

- 前缀为与代码类型名一致的小写英文，前缀与后缀之间固定一个 `-`；仅解析第一个 `-` 之前的部分即可反推类型，后缀中的 `-` 不参与类型判断。
- 后缀在创建记录时由 `crypto.randomUUID()` 生成并写入本地持久状态；同一类型内唯一，渲染、同步重试、冲突导入和 JSON 备份还原都不会重新生成，ID 保持稳定。
- 禁止使用无前缀的纯随机串、纯自增序号或裸 UUID 作为文档资源 ID；JSON 备份导入会校验 `list-` / `task-` 前缀与后缀格式。
- DataRoost 生成的冲突副本 ID 形如 `<原记录 ID>~conflict~<时间戳>-<随机后缀>`，仍保留原记录的类型前缀（例如 `task-<uuid>~conflict~...`），按原类型处理。
- 标签是任务文档内的字符串数组，不是独立文档资源，因此不占用 `doc` ID 前缀。

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `storage` | 在 `chrome.storage.local` 保存任务、设置、同步配置与 SDK 状态。 |
| `alarms` | 周期同步（设置页可选 1 / 5 / 15 / 30 / 60 分钟）；被回收的 Service Worker 可被定时唤醒。 |
| `http://127.0.0.1:8654/*` | 仅用于连接默认 DataRoost 服务。 |
| 可选 `http://*/*`、`https://*/*` | 仅在用户保存自定义 DataRoost 地址时，按**精确 origin** 运行时申请；安装时不授予、不访问。 |

- 无遥测、无统计、无远程代码，不加载任何远程脚本；扩展 CSP 仅允许 `'self'`。
- 只有在用户配置 DataRoost 后才会访问所填服务地址；未配置时只读写本地存储。
- Token 只保存在本机 `chrome.storage.local` 的 `ext-work-todo:dataroost:config` 专用键中；不会回显到页面、状态摘要、日志、导出文件或仓库。Token 有效期间该键为明文存储（这是后台被唤醒后向 DataRoost 认证所必需），请保护浏览器配置文件，并在测试后吊销一次性 Token。
- 非本机地址使用明文 `http://` 时，设置页会提示 Token 与数据将明文传输，建议使用 HTTPS。

## 开发与测试

要求：Node.js ≥ 22、Python 3（仅用于 ZIP 打包，只用标准库）、Playwright Chromium。

```bash
npm ci
npx playwright install chromium

npm run lint          # ESLint
npm run test:unit     # node:test 纯函数测试
npm run test:python   # 版本递增与打包参数测试（Python 标准库）
npm run test:e2e      # Playwright 加载真实扩展的端到端测试
npm run validate      # 权限/CSP/密钥/SDK、图标尺寸等静态检查
npm run icons         # 按 16/32/48/128 分别从独立矢量几何栅格化 icons/*.png
npm run package       # 自动 patch 版本 +1，生成新版本 ZIP 与无版本号解压目录 dist/ext-work-todo/
npm run package:current  # 不递增版本，按当前 manifest 版本重建
npm run verify        # lint + unit + python + validate
```

真实 DataRoost 同步验收需要本机可访问的 DataRoost 服务和一次性测试 Token：

```bash
DR_TOKEN_FILE=/absolute/path/to/test.token npm run test:sync
# Token 被吊销后，再验证 auth_error 流程：
DR_TOKEN_FILE=/absolute/path/to/revoked.token node tests/sync/run.mjs --auth-only
```

`tests/sync/run.mjs` 会清空 Token 允许的两个**测试集合**中的记录，切勿指向包含真实数据的集合。它验证真实的推送/拉取、1 分钟周期 alarm 自动拉取且不推送心跳或空写入、离线修改与浏览器重启恢复、冲突副本导入、`resync_required`、`strategy_required` 的两种策略、无效 Token 与权限缺失降级，以及 Token 不泄漏到其他存储键或页面。

CI（`.github/workflows/ci.yml`）在 `push` / `pull_request` 上运行静态校验、单元测试、Python 版本测试、E2E，并用 `--no-bump` 按已提交的 `manifest.json` 版本打包，上传带版本 ZIP artifact 与无版本号解压目录 artifact `ext-work-todo-unpacked`；推送 `v*` tag 时校验 tag 与 `manifest.json` 版本一致，然后创建 GitHub Release 并上传 ZIP。同步测试需要真实 DataRoost，不在 CI 中运行。

## 设计说明

- `src/domain.js`：纯规则（命令、排序、筛选、周报、CSV、文档映射），不依赖浏览器 API。
- `src/config.js`：DataRoost 配置校验、origin 规范化与连接指纹。
- `src/sync-core.js`：待投影日志、状态规范化、从 SDK 副本重建本地数据、冲突/问题提取。
- `src/custom-select.js` + `select.css`：将原生 `<select>` 渐进增强为自定义可访问下拉（Popover 顶层弹层、方向键/Enter/Esc/首字母键盘操作、点击外部关闭），覆盖筛选、任务编辑、归档筛选与 Options 的全部下拉。
- `background.js`：唯一的数据写入者与同步所有者；命令队列串行处理命令与同步；所有监听器在顶层注册。
- `popup.js` / `options.js`：只读快照、通过消息提交命令/配置；不导入 SDK。
- 本地权威状态存放在 `ext-work-todo:state`。配置 DataRoost 后，业务变更先写入本地状态与待投影日志，再投影到 SDK 的本地集合/outbox，由 SDK 负责推送、重试、游标与重同步；同步完成后从 SDK 存活文档重建业务状态。这样即使 Service Worker 在离线时被回收、SDK 客户端暂时无法创建，本地功能仍可用且修改不会丢失。
- 同步器命名空间由 `baseUrl + 数据集合名 + 设置集合名` 的指纹隔离；更换目标不会复用旧服务器的游标。
- 图标由 `scripts/generate-icons.mjs` 为 16 / 32 / 48 / 128 像素分别用贴合像素网格的矢量几何独立栅格化（不是同一张位图缩放），`icons/icon.svg` 为 128px 主矢量参考；Popup 与 Options 页面按显示尺寸选用更高分辨率源图。

更多细节见 [docs/dataroost.md](docs/dataroost.md)。

## 已知限制

- 仅面向 Chromium 系浏览器 MV3（Chrome / Edge ≥ 120）；未针对 Firefox / Safari 验证（alarm 最小周期与后台模型不同）。
- 单设备内列表/任务顺序为手动维护；多设备同时修改同一条记录时由 DataRoost 生成冲突副本并交由用户处理，不做字段级自动合并。
- 数据格式目前为 schema version 1，尚无旧版本迁移逻辑。
- 自定义服务地址需要保存时授权对应 origin；授权被浏览器撤销后同步会停在 `permission_missing`，重新保存配置即可再次申请。
- 周期同步在设置页提供 1 / 5 / 15 / 30 / 60 分钟固定选项（默认 1 分钟），底层使用 `chrome.alarms`；manifest 声明 `minimum_chrome_version: 120` 以匹配 SDK 的 alarm 语义。

## 贡献与安全

- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全策略：[SECURITY.md](SECURITY.md)
- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- 变更记录：[CHANGELOG.md](CHANGELOG.md)
- 第三方声明：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## License

[MIT](LICENSE) © 2026 ext-work-todo contributors.
