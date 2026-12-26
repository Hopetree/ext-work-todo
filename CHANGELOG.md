# Changelog

本项目的所有重要变更都会记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [1.0.17] - 2026-12-27

### Changed

- 移除周期定时同步向 settings KV 写入并推送 `syncCount`、`lastTimerTick` 心跳键的行为；`timerSyncCount` / `lastTimerSyncAt` 仅保留在本地状态供 Options 面板展示。无业务变更的周期同步只拉取远端变化，不再产生无意义的服务端写入、历史记录或游标推进。
- 旧版本遗留的 `syncCount` / `lastTimerTick` 继续在读取设置时被忽略（兼容旧服务端），但新版本不再写入或推送，不进入业务设置或 JSON 备份。
- 真实同步验收改为断言周期同步后服务端 settings KV 不存在心跳键；静态校验禁止 background 再次写入/推送这两个键；文档同步更新。

## [1.0.16] - 2026-12-27

### Docs & Hardening

- 明确 DataRoost `doc` 集合资源 ID 约定为 `<类型前缀>-<唯一后缀>`，并在 `README.md`、`docs/dataroost.md` 与 `src/domain.js` 注释中补充类型 → 前缀对照表：`list` → `list-`、`task` → `task-`。
- 新增 `docTypeFromId` / `isValidDocId`：从 ID 反推类型时只解析第一个 `-` 之前的前缀；`src/sync-core.js` 的记录分类与冲突类型识别统一改用该解析。
- JSON 备份导入收紧文档 ID 校验：必须为 `list-<后缀>` 或 `task-<后缀>`，后缀以字母或数字开头、同类型内唯一；拒绝裸 UUID、无前缀随机串与错误类型前缀；新增相应单元测试。

## [1.0.15] - 2026-12-27

### Changed

- 扩展显示名由 `ext-work-todo` 改为 **Work Todo**：更新 `manifest.json` 的 `name` 与工具栏 `action.default_title`、Popup / Options 页面标题、Options 页品牌标识与页脚；JSON 备份导出的 `app.name` 也写入 `Work Todo`。
- 仓库与目录名、发布包名（`ext-work-todo-v<version>.zip` / `dist/ext-work-todo/`）、存储键、DataRoost 集合名与 JSON 备份格式标识（`ext-work-todo-backup`）保持 `ext-work-todo` 不变。打包与静态校验改为分别校验项目标识和扩展显示名，不再要求 `manifest.name` 等于目录名；GitHub Release 标题改为 `Work Todo v<version>`。
- 文档补充「扩展显示名为 Work Todo、项目/目录标识为 ext-work-todo」的说明并更新 Options 截图。

## [1.0.14] - 2026-12-27

### Docs

- 在 `README.md`、`docs/dataroost.md`、`THIRD_PARTY_NOTICES.md` 补充 DataRoost 项目地址：<https://github.com/Hopetree/dataroost>。
- `docs/dataroost.md` 第 1 节改为表格化速查：核心流程表、同步方式（触发方式）表（首次接入、保存配置、安装/启动、周期定时、数据变更防抖、手动、离线/Token 恢复、JSON 导入后同步，以及“刷新状态”非同步说明）、首次接入默认规则表与运行期数据更新场景表；补充“以服务器为准”的本地影响范围说明。

## [1.0.13] - 2026-12-26

### Changed

- 周期同步间隔从数字输入改回自定义下拉，固定选项为 `1 / 5 / 15 / 30 / 60` 分钟（标签显示“1 分钟”等），默认 1 分钟；配置校验只接受这五个值，旧的 0.5、12.5 等存量值读取时回退为 1 分钟。
- 移除 Options 页头部“在标签页打开任务面板 ↗”链接按钮及相关样式。

## [1.0.12] - 2026-12-26

### Fixed

- 修复归档页“列表”筛选（以及“还原到”等内联下拉）在页面背景上透明、看不出边框的问题：为 `.field-inline` 自定义下拉设置白色背景、`1px` 边框、圆角与轻阴影，并补充悬停/展开/聚焦边框色；新增 E2E 校验其计算样式为白底与可见边框。

## [1.0.11] - 2026-12-26

### Changed

- Popup 快速添加行与搜索/筛选行统一列宽：两个输入框等宽，右侧“添加”与“筛选”按钮固定 72px 等宽，行高保持不变；新增 E2E 宽度对齐断言。筛选按钮显示计数徽标时仍可容纳。

## [1.0.10] - 2026-12-26

### Changed

- 压缩 Popup 顶部栏、页签、快速添加、搜索、筛选摘要与任务卡片的纵向间距，在 Chrome 扩展弹窗 600px 高度上限内默认完整显示 4 条标准任务（含标题、优先级、截止日期、进度条与操作）；超过 4 条时仅任务视图滚动。新增 E2E 布局断言：4 条任务时 `viewScrollHeight === viewClientHeight` 且最后一条卡片完整位于视口内。

## [1.0.9] - 2026-12-26

### Docs

- `docs/dataroost.md` 新增“1. 同步机制与场景速查”：总览本地优先与 outbox 流程；首次接入默认规则表（空/空、空/有自动拉取、有/空自动推送、两侧都有数据停在 `needs_strategy` 并说明 `merge` 与 `server-wins`）；运行期场景表（本地修改、远端修改、doc/kv 冲突、离线与重启、归档/删除、重同步、定时心跳、JSON 导入、认证与权限错误）。
- 重排文档章节编号，并在 README 的 DataRoost 配置摘要中直接链接该节。

## [1.0.8] - 2026-12-26

### Added

- Options 新增与参考效果一致的“同步状态与操作”面板：大号“定时同步次数”、带秒的“上次同步（含触发方式）”“上次定时触发”“定时同步间隔”四个指标卡，暗色诊断信息区（状态、服务、集合、alarm、本地队列、最近一轮拉取/推送/冲突、更新时间）以及“立即同步”“刷新状态”按钮。
- 定时同步心跳：每次 alarm 触发时把 `syncCount` 与 `lastTimerTick` 写入 settings KV 集合并随本轮同步推送，可在 DataRoost 管理台直接核对定时同步；重建业务设置与 JSON 备份会忽略这两个诊断键。
- 新增 `刷新状态` 操作；`formatDateTime` 支持秒级显示，同步时间完整展示不截断。

### Notes

- 使用隔离的 DataRoost 0.2.0 实例重新跑通完整真实同步验收（26 项，含周期 alarm 与心跳、离线恢复、冲突、`resync_required`、策略接入、Token 失效与权限缺失），确认同步核心在无头 Chromium 中工作正常。

## [1.0.7] - 2026-12-26

### Added

- 整体业务数据的 JSON 导出与导入：Options 新增“数据备份（JSON）”卡片，导出 `ext-work-todo-backup-YYYY-MM-DD.json`（列表含软删除元数据、任务含归档、设置）；导入前校验 `format/schemaVersion/实体字段/ID 唯一/列表引用/完成与进度一致性/设置键` 并展示确认摘要，确认后整体替换本地业务数据，非法文件不修改数据。
- 备份不包含 DataRoost 地址、Token、同步队列、冲突副本与问题列表；已配置 DataRoost 时导入差异会进入同步 outbox；补齐版本化导出结构、错误提示、下载文件名与导入确认对话框。
- 新增备份往返、替换导入、非法文件拒绝、DataRoost 投影差异等单元测试与真实文件下载/上传/确认的 E2E 测试。

## [1.0.6] - 2026-12-26

### Changed

- Options 偏好设置中“新任务默认优先级”与“Popup 显示名称”改为同一行两列等宽布局，窄屏（≤760px）自动回退为单列；提示文字分别归入对应列。

### Fixed

- Popup 重渲染时（命令响应与后台广播连续触发）稳定保留进度滑块、任务拖拽把手与列表拖拽把手的键盘焦点，避免连续键盘调整后焦点丢失；重复执行滑块键盘 E2E 验证通过。

## [1.0.4] - 2026-12-26

### Added

- Popup 顶部项目显示名称改为可配置，默认值“工作待办”；在 Options 的“偏好设置”中保存（1–40 字符，自动清理首尾及连续空白），实时更新已打开的 Popup 与页面标题，并作为 `projectName` 键值随 DataRoost 设置集合同步。扩展标识、发布包名和集合名保持 `ext-work-todo` 不变。

## [1.0.3] - 2026-12-26

### Changed

- Options 页同步状态概览调整列宽：为“上次同步”“上次定时触发”分配更宽的时间列，取消时间文本省略，完整显示 `YYYY-MM-DD HH:mm`；触发方式、待同步、冲突副本、定时同步等列相应收窄；窄屏按 3 列 / 2 列换行。

## [1.0.2] - 2026-12-26

### Changed

- 周期同步间隔从固定下拉改为手动数字输入（单位“分钟”），支持 0.5–60 分钟（步进 0.5，Chrome 120+ 最小 0.5 分钟），保存前做范围校验；默认仍为 1 分钟。

## [1.0.1] - 2026-12-26

### Changed

- `npm run package` 每次构建前自动递增 `manifest.json` 的 patch 版本，ZIP 文件名、解压目录内的 manifest 与 Options 版本徽标随之更新；`--bump minor|major` 可指定递增级别，`npm run package:current` / `--no-bump` 可按当前版本重建。
- `dist/` 只保留最新版本 ZIP 与无版本号解压目录 `dist/ext-work-todo/`，旧版本 ZIP 在构建成功后自动清理。
- CI 打包使用 `--no-bump` 构建已提交的 manifest 版本，确保推送 `v*` tag 时产物版本与 tag 一致；新增 Python 版本脚本测试。

## [1.0.0] - 2026-12-26

### Added

- Options 页面头部与页脚显示当前扩展版本（直接读取 `manifest.json` 版本）。
- 任务列表内可直接拖动进度滑块修改进度，并按 5 个进度区间显示不同颜色（0% 灰、1–30% 珊瑚红、31–70% 琥珀、71–99% 蓝、100% 翠绿）；百分比徽标、ARIA 文本与完成状态实时联动。
- 全局自定义可访问下拉组件 `src/custom-select.js` + `select.css`，替换浏览器原生 `<select>` 弹层：支持顶层弹层、选中态、悬停/键盘高亮、方向键/Enter/Esc/首字母检索、点击外部关闭，并适配对话框内使用。
- 构建产物同时包含无版本号解压目录 `dist/ext-work-todo/`，每次 `npm run package` 先清空再按运行时白名单重建，可直接在浏览器中“加载已解压的扩展程序”。
- 多任务列表：创建、切换、重命名、删除（任务自动归档而非永久删除）与手动拖拽排序，顺序自动保存。
- 快速创建任务：取设置项默认优先级与当周周五截止日期，新任务排在当前分组最前。
- 任务编辑：标题、所属列表、优先级、截止日期、标签、备注与 0–100 进度。
- 进度与完成联动：进度 100 自动完成，降低自动恢复未完成；勾选完成设为 100%，取消设为 0%。
- 挂起 / 取消挂起、按默认元组排序、同组内手动拖拽与键盘 `Alt + ↑/↓` 重排。
- 归档与还原：单条 / 批量还原（可指定目标列表）、单条 / 批量永久删除、搜索、按列表筛选与 CSV 导出。
- 标题与备注实时搜索、优先级 / 完成 / 归档 / 挂起 / 标签组合筛选与一键清除。
- 按列表分组的“本周工作”纯文本周报（`本周工作：`、`1、列表名`、两空格缩进的 `（1）标题 (进度%)`，不使用 Markdown）：排除已归档与已挂起任务，可编辑、保存草稿、重新生成与一键复制。
- DataRoost 0.2.0 双向同步：`doc` 数据集合与 `kv` 设置集合，后台 Service Worker 独占同步所有权，离线优先与待投影日志。
- 首次接入 `strategy_required` 显式选择（合并 / 经二次确认的以服务器为准）、冲突副本中心、`resync_required`、Token 失效提示、周期 `chrome.alarms`、主机权限缺失降级与同步问题列表。
- 开源配套：MIT License、贡献指南、安全策略、行为准则、第三方声明、DataRoost 对接文档。
- 测试与 CI：领域与同步核心单元测试、Playwright 真实扩展 E2E、真实 DataRoost 同步验收脚本、GitHub Actions 校验 / 测试 / 打包 / tag 发布。
