# Changelog

本项目的所有重要变更都会记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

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
