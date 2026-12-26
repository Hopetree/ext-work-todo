# DataRoost 同步

本文说明 **Work Todo**（仓库与项目标识 `ext-work-todo`）如何接入 [DataRoost](https://github.com/Hopetree/dataroost) 0.2.0（同步协议 v1），以及如何复现同步验收。DataRoost 项目地址：<https://github.com/Hopetree/dataroost>。实现依据：DataRoost `docs/integration-extension.md`、`docs/protocol.md` 与官方 `single-extension` 参考实现的接入模式；SDK 构建产物随扩展本地打包在 `vendor/dataroost-sync.esm.js`。

## 1. 同步机制与场景速查

### 1.1 核心流程

| 步骤 | 发生位置 | 做什么 |
| --- | --- | --- |
| 1. 本地先写 | Background Service Worker | 任意业务命令原子写入 `ext-work-todo:state` 与待投影日志 `pendingOps`，页面立即更新；离线也不受影响 |
| 2. 投影进 SDK | Background | 串行队列把 `pendingOps` 转成 SDK 本地记录/outbox（`put/delete`、`setItem/removeItem`），成功后从 `pendingOps` 移除 |
| 3. 执行一轮同步 | DataRoost SDK | 对数据集合与设置集合依次执行：确认集合存在 → 第一次拉取变更 → 推送 outbox（为空则不发推送请求）→ 第二次拉取变更 |
| 4. 回写本地 | Background | 同步成功后用 SDK 的存活文档与 KV 条目重建本地业务数据、冲突副本与问题列表，并广播快照刷新 Popup / Options |

Token、DataRoost 配置、SDK 状态与 outbox 都持久化在 `chrome.storage.local`，不依赖常驻内存；同步队列与本地命令队列串行执行，避免相互覆盖。

### 1.2 同步方式（触发方式）

| 同步方式 | 触发时机 | 触发标识 / 计数 | 行为与数据更新 | 说明 |
| --- | --- | --- | --- | --- |
| 首次接入 / 初始化同步 | 保存配置后，SDK 集合尚未初始化 | `config` | 先投影本地 `pendingOps`，再执行 `initialize()` 确保集合；仅一侧有数据时自动拉取或上传；两侧都有数据时停在 `needs_strategy` | 选择 `merge` 或 `server-wins` 后立即完成初始化并执行普通同步 |
| 保存配置后同步 | 保存 DataRoost 配置（地址、Token、集合、间隔） | `config` | 重建 SDK 客户端与 alarm；同目标仅修改 Token/间隔时保留本地队列；地址或集合名变化时切换新的 SDK 命名空间，并把当前本地业务数据作为新连接的首批数据重新接入 | 校验失败或主机权限被拒绝时不保存、不触发 |
| 安装 / 浏览器启动同步 | 扩展安装完成或浏览器启动 | `install` / `startup` | 确保周期 alarm；已配置且不处于终止状态时执行一轮普通同步，拉取远端更新并补齐本地 outbox | `auth_error / blocked / permission_missing / needs_strategy` 状态下跳过 |
| 周期定时同步 | `chrome.alarms` 到达所选间隔（`1 / 5 / 15 / 30 / 60` 分钟） | `timer`；`timerSyncCount + 1` | 先更新本地 `timerSyncCount` / `lastTimerSyncAt`，再把 `syncCount` 与 `lastTimerTick` 写入 settings KV 后参与本轮同步；因此**即使业务数据没有变化，也会真实推送这两个心跳键** | 不依赖常驻内存，Service Worker 被回收后由 alarm 唤醒 |
| 数据变更防抖同步 | 任意本地业务命令完成（新增/编辑任务、设置、归档、导入等） | `change` | 900ms 防抖后执行一轮普通同步：把 `pendingOps`/SDK outbox 推送到服务端并拉取远端更新；连续多次修改合并触发 | 未配置 DataRoost 时不排队；SW 在防抖期间被回收时数据仍持久化，由后续 alarm/启动/手动同步补齐 |
| 手动同步 | 点击 Options 页“立即同步” | `manual` | 立即执行一轮普通同步，不增加定时计数、不写心跳；若 outbox 为空且远端无变化，只做集合同步探测，不发送业务推送 | 未配置或正在同步时按钮不可用 |
| 离线 / Token 恢复后的同步 | 网络恢复后的下一次 alarm、启动或手动同步；或保存新的有效 Token 后 | 沿用当前触发（`timer` / `startup` / `manual` / `config` 等） | 保留的 `pendingOps` 与 SDK outbox 继续补齐；`offline` 解除后从上次游标继续拉取；`auth_error` 保存新 Token 后重新创建客户端并重试 | 没有独立的“网络恢复”事件，依赖周期 alarm、启动、手动或保存配置触发 |
| 导入 JSON 备份后的同步 | 已配置 DataRoost 时确认导入备份 | 命令完成后触发 `change` 防抖 | 本地业务数据整体替换，差异转为 `pendingOps`：新增/修改→`put`，缺失的旧记录→`delete`，设置→`set/remove`，随后按普通同步推送 | 未配置 DataRoost 时只替换本地数据，不产生网络请求；Token、配置与冲突副本不变 |
| 刷新状态（非同步） | 点击 Options 页“刷新状态” | 无 | 只重新读取后台快照与 alarm 调度状态并刷新界面 | 不发起同步请求，不修改 `lastSyncAt` 或最近一轮统计 |

### 1.3 首次接入：不手动选策略时的默认行为

| 本地业务数据 | 服务端数据 | 默认行为 |
| --- | --- | --- |
| 空 | 空 | 只确保两个集合存在并初始化游标，不产生业务记录 |
| 空 | 有 | 自动按 `merge` 处理（实际效果为**拉取**）：服务端全量快照进入本地 SDK 副本，再重建本地业务数据；不上传空数据、不弹出策略选择 |
| 有 | 空 | 自动按 `merge` 处理（实际效果为**推送**）：本地数据以 `base_rev=0` 上传到服务端 |
| 有 | 有 | **不自动合并、不自动覆盖**：SDK 抛出 `strategy_required`，状态变为 `needs_strategy`；等待选择期间本地仍可用、修改进入 `pendingOps`、自动同步暂停，必须在 Options 显式选择以下之一 |

- `merge`（推荐）：保留两侧数据。`doc` 中同一记录双方都有修改且无法直接应用时，服务器版本成为原记录，本地意图生成 `~conflict~` 冲突副本并上传；`kv` 中同一键按最后写入者生效。
- `server-wins`：需二次确认；丢弃本地同步集合数据与未推送修改，按服务器快照重建本地。服务器数据本身不受影响。
- “有数据”按集合判断：集合中存在至少一条**存活记录**（`doc` 文档，或 `kv` 键，包含 settings 中的诊断心跳键）；集合已创建但为空不算有数据。

### 1.4 运行期数据更新场景

| 场景 | 数据更新机制 |
| --- | --- |
| 本地新建/编辑任务、改进度/完成、挂起、归档、列表与任务排序、修改设置 | 先原子写入本地状态 + `pendingOps`，页面立即更新；投影进 SDK 本地集合/outbox；900ms 防抖后推送。网络慢或失败不影响本地操作 |
| 远端新增/修改/删除 | 拉取写入 SDK 本地副本；同步结束后重建本地业务数据并广播刷新页面。本地仍有待推送修改的记录不会被远端拉取直接覆盖 |
| 两端修改同一条 `doc` 记录 | 推送冲突时原记录采用服务器版本；本地载荷另存为 `~conflict~` 副本并上传；在 Options“冲突副本与同步问题”中可导入为新任务/列表或删除副本 |
| 两端修改同一个 `kv` 键 | 最后到达服务端的写入生效（LWW），不生成冲突副本；本地设置最终以 SDK 结果重建 |
| 离线、服务不可用、浏览器或 Service Worker 重启 | 本地读写正常，修改留在 `pendingOps` / SDK outbox，状态 `offline`；恢复后由周期 alarm、手动同步或启动同步补齐，不丢修改 |
| 本地归档 / 永久删除 / 删除列表 | 归档是任务文档的字段更新；删除列表为软删除（保留 `deletedAt` 元数据，任务自动归档）；永久删除任务或移除设置键会删除对应 SDK 记录/键并同步为服务端删除/墓碑 |
| 服务端墓碑清理或游标失效 | SDK 收到 `resync_required` 后自动全量重同步，并保留/合并本地待推送意图；结果摘要 `resynced=true`，`doc` 冲突仍可能生成冲突副本 |
| 周期定时触发 | 更新本地 `timerSyncCount` / `lastTimerSyncAt`，并将 `syncCount` 与 `lastTimerTick` 写入 settings KV 后随本轮同步推送；这两个诊断键不进入业务设置重建或 JSON 备份 |
| 以服务器为准（`server-wins`） | 本地同步集合的记录、游标与未推送修改被服务器快照替换；随后重建本地业务状态。仅影响本扩展同步数据，不修改 DataRoost 中已有数据 |
| Token 失效/被吊销、无集合权限、缺少主机权限 | 分别进入 `auth_error` / `blocked` / `permission_missing`，停止自动重试但保留本地数据与队列；按设置页提示更新 Token、集合或权限后继续 |

## 2. 集合与数据模型

| 集合（默认名，可在设置页修改） | 模式 | 内容 |
| --- | --- | --- |
| `ext-work-todo.data` | `doc` | 记录 ID 固定为 `<类型前缀>-<唯一后缀>`：列表 `list-<uuid>`、任务 `task-<uuid>`；载荷是完整的列表/任务 JSON 文档（`schemaVersion: 1`、`kind: "list" \| "task"`）。 |
| `ext-work-todo.settings` | `kv` | 业务键 `defaultPriority`、`projectName`、`reportDraft`、`reportUpdatedAt`；只有用户实际修改过的配置才写入。另有诊断键 `syncCount`、`lastTimerTick`，仅由定时同步心跳写入，不属于业务设置，也不进入 JSON 备份。 |

- 数据集合必须为 `doc`、设置集合必须为 `kv`，两者不能同名；集合模式创建后不可修改。
- 集合名规则：`^[a-z0-9][a-z0-9._-]{0,63}$`。
- 任务/列表记录不包含 Token。归档任务仍是数据集合中的存活文档；永久删除才会删除文档。删除列表是软删除（`deletedAt`），以保留归档任务的列表名。
- **文档资源 ID 前缀约定**：`doc` 集合内每个文档 ID 必须带能直接区分资源类型的前缀并以一个 `-` 连接唯一后缀，仅凭第一个 `-` 之前的部分即可判断类型，后缀中的 `-` 不参与解析。实际类型 → 前缀对照如下：

  | 类型（代码 `kind`） | ID 前缀 | 示例 |
  | --- | --- | --- |
  | `list`（列表） | `list-` | `list-<uuid>` |
  | `task`（任务） | `task-` | `task-<uuid>` |

  后缀由 `crypto.randomUUID()` 在创建时生成，同类型内唯一且持久化后保持不变（渲染、同步重试、JSON 还原都不重生成）；不得使用无前缀随机串、纯自增序号或裸 UUID。JSON 备份导入会校验类型前缀与后缀格式；标签等内嵌字段不是独立文档资源，不占用 `doc` 前缀。

- Options 页的“数据备份（JSON）”只导出业务数据（`lists`、`tasks`、`settings`），不包含 DataRoost 配置、Token、冲突副本或问题记录；导入替换本地业务数据时，如已配置 DataRoost，会产生相应的本地变更并进入 SDK outbox 同步。
- 冲突副本由 SDK 以 `<原记录 ID>~conflict~<时间戳>-<随机后缀>` 写入同一 `doc` 集合，保留原记录的类型前缀（如 `task-<uuid>~conflict~...`），不会自动成为正式任务或列表。

## 3. 服务端准备

1. 启动 DataRoost（默认 `http://127.0.0.1:8654`），确认 `GET /api/v1/health` 返回 `{"status":"ok",...}`。
2. 登录管理台，在“集合管理”创建：
   - `ext-work-todo.data`，模式 `doc`
   - `ext-work-todo.settings`，模式 `kv`
3. 在“客户端”新建 Token：类型选“浏览器扩展”，集合权限只勾选以上两个集合（或使用“仅允许指定集合”），并按需设置有效期。
4. 复制一次性显示的 `dr_...` Token。

Token 只保存在 `chrome.storage.local` 的 `ext-work-todo:dataroost:config` 键。设置页不会回显已保存的 Token；留空保存表示继续沿用旧 Token。

## 4. 后台所有权与本地优先

```text
Popup / Options（不导入 SDK）
        │ chrome.runtime.sendMessage
        ▼
Background Service Worker（唯一写入者、唯一同步入口）
        ├─ 本地权威状态 ext-work-todo:state
        │    lists / tasks / settings / pendingOps / conflicts / issues
        ├─ 待投影日志 pendingOps（本地变更 → SDK 本地集合）
        ├─ createClient(doc 集合) + createSyncedStorage(kv 集合)
        │    SDK 状态保存在 dataroost:ext-work-todo-{data|settings}-<指纹>:state
        └─ chrome.alarms 周期任务 + 防抖 + 手动同步
        ▼
DataRoost 同步 API
```

**为什么有本地权威状态？** SDK 的 `createClient` / `createSyncedStorage` 创建时会请求服务端 `/meta`。Service Worker 在离线时被唤醒后无法创建客户端，如果业务读取依赖 SDK，离线本地功能将不可用。因此：

1. 所有业务写入先原子更新 `ext-work-todo:state` 并记录 `pendingOps`（同一 `chrome.storage.local.set`）。
2. 后台串行队列随后把 `pendingOps` 投影进 SDK 本地集合（`put/delete`、`setItem/removeItem`），SDK 负责持久化 outbox 与网络推送；投影成功后从 `pendingOps` 删除。
3. 同步完成后，后台从 SDK 存活文档与 KV 条目重建本地业务数据与冲突列表。此时 `pendingOps` 必为空，且命令与同步共用同一串行队列，不会覆盖尚未投影的本地写入。
4. Service Worker 被回收或离线时，未投影操作留在 `pendingOps`，SDK 自己的 outbox 留在其 `dataroost:` 状态键中；恢复后继续完成。

**命名空间隔离**：SDK 适配器名由 `baseUrl + 数据集合名 + 设置集合名` 的 FNV-1a 指纹决定。修改服务地址或集合名会使用全新的 SDK 状态，并把当前本地数据作为新连接的首批数据（旧服务器集合不会被删除）；旧命名空间的适配器状态在保存时清理。

**同步触发**

- `chrome.runtime.onInstalled` / `chrome.runtime.onStartup`：确保 alarm；已配置时触发同步。
- `chrome.alarms` 周期任务 `ext-work-todo:periodic-sync`：在设置页通过下拉选择间隔（1 / 5 / 15 / 30 / 60 分钟，默认 1 分钟）；每次定时触发先增加 `timerSyncCount` 与 `lastTimerSyncAt`，并把 `syncCount`（累计定时次数）与 `lastTimerTick`（本地时间 `YYYY-MM-DD HH:mm:ss`）写入 settings KV 集合后参与本轮同步。两键在重建业务设置时被忽略，不会显示为未知设置或进入 JSON 备份，可在 DataRoost 管理台直接查看更新。
- 业务数据变化：命令完成后 900ms 防抖触发。
- 手动“立即同步”。
- 不使用 `setInterval`，所有监听器在 Service Worker 顶层同步注册。

状态流程（`ext-work-todo:dataroost:status`，不含 Token）：

```text
unconfigured → idle → syncing → synced
                          ├→ offline（网络错误，自动重试）
                          ├→ needs_strategy（等待用户选择，不自动重试）
                          ├→ auth_error（清空缓存的 SDK 客户端，保存新 Token 后恢复）
                          ├→ permission_missing（主机权限缺失）
                          ├→ blocked（forbidden / collection_mode_mismatch / protocol_mismatch）
                          └→ error（其他错误）
```

`auth_error / permission_missing / blocked / needs_strategy` 状态下周期同步不会反复无效重试；手动同步或重新保存配置可以重新尝试。

## 5. 首次接入

全新本地状态没有任何列表/任务/设置键，首次配置时如果服务器已有数据，会直接拉取，不会要求选择策略。

当本地与服务器都已有数据时：

1. 后台按集合调用 `initialize()`，捕获 `strategy_required`，状态变为 `needs_strategy`。
2. 设置页显示“首次接入：请选择处理方式”，在用户选择前不改动任何一侧；等待期间本地仍可继续使用，新修改留在 `pendingOps`。
3. **合并（推荐）**：`initialize({ strategy: 'merge' })`；两侧数据保留，同一记录双方都有修改时由 SDK 生成冲突副本。
4. **以服务器为准**：点击后弹出二次确认对话框，必须勾选“我已知晓：本地同步数据将被丢弃，并以服务器为准”才能确认；执行 `initialize({ strategy: 'server-wins' })` 后，本地同步集合的数据和待推送修改会被丢弃，本地状态从服务器快照重建。

选择策略前会先把 `pendingOps` 投影到尚未初始化的 SDK 本地集合，因此等待期间的本地修改也会参与 `merge`（或在 `server-wins` 时按提示丢弃）。

## 6. 冲突与错误处理

| 情况 | SDK 行为 / 扩展处理 |
| --- | --- |
| `doc` 冲突 / `deleted_conflict` | SDK 把本地意图保存为新 ID 的冲突副本并上传，原记录采用服务器状态；扩展把副本显示在设置页“冲突副本与同步问题”并让 Popup 显示提示条。用户可“导入为新任务/列表”（新 ID、活动状态；不存在原列表时回退到第一个活动列表，必要时建“收件箱”）或“删除副本”（同步删除服务器副本）。 |
| `kv` 冲突 / superseded | 按最后写入者生效；同步后以 SDK 结果重建 `settings`，不生成冲突副本。 |
| `resync_required` | SDK 自动全量重同步并保留本地待推送意图（`doc` 冲突可能生成冲突副本）；状态摘要显示 `resynced: true`。 |
| `auth_error`（401，Token 无效/过期/吊销/轮换） | `sanitizeError` 生成友好提示，清空进程内 SDK 客户端缓存，状态变为 `auth_error`；本地功能继续可用，保存新 Token 后重新创建客户端并补齐 `pendingOps`。 |
| `forbidden`（403） | 状态 `blocked`，提示检查集合白名单；不会自动重试。 |
| `collection_mode_mismatch` | 状态 `blocked`，提示数据集合必须为 `doc`、设置集合必须为 `kv`。 |
| `protocol_mismatch` | 状态 `blocked`，提示内置 SDK 与服务端协议不兼容。 |
| 主机权限缺失 | 后台在创建 SDK 前用 `chrome.permissions.contains` 校验该 origin；缺失时状态 `permission_missing`、不发起请求。设置页保存自定义地址时通过 `chrome.permissions.request` 申请精确 origin，拒绝则配置不保存并提示，本地功能不受影响。 |
| 离线 / 网络错误 | 状态 `offline`，保留 `pendingOps` 与 SDK outbox；周期 alarm 或手动同步自动补齐。 |
| 单条 `invalid_payload` / `payload_too_large`（非重试） | SDK 把该条标为 failed 并发出 error 事件；扩展把可读说明与记录 ID 写入“同步问题”列表，状态保留 `lastError` 与 `failedCount`，提供“重试失败记录”。修正任务内容后重新保存会替换待推送载荷。 |
| 集合中的未知/无效文档 | 不删除服务器记录；不导入业务状态，在“同步问题”中列为 `unknown_record` / `invalid_record`；孤立任务（列表不存在）保留并提示 `orphan_task`。 |

错误消息在写入状态或展示前会移除 Token 模式与已配置 Token 的原值。

## 7. 验证清单与对应测试

| 接入指南第 6 节条目 | 自动化/手工验证 |
| --- | --- |
| 1. 加载已解压扩展 | `npm run test:e2e` 与 `tests/sync/run.mjs` 均用 Playwright 自带 Chromium 以 `--load-extension` 加载仓库目录；页面捕获 0 个 console error / page error。 |
| 2. 保存配置并拉取/创建集合 | `tests/sync/run.mjs` A 首次保存 → `synced`；B 首次保存后无需额外操作即看到 A 推送的任务。 |
| 3. 本地写入并出现在服务端 | A 新增任务后直接通过独立 SDK 客户端读取服务端记录校验；后续多步同样校验。 |
| 4. 断网修改、恢复后补齐 | A `context.setOffline(true)` 后新增/修改任务，状态 `offline`、服务端无变化；关闭整个浏览器后重新打开同一 profile，恢复在线并同步，任务到达服务端。 |
| 5. 等待一个周期确认定时触发 | A 与 B 均设为 1 分钟；B 新增任务后不在 A 点击任何按钮，等待 `timerSyncCount ≥ 1` 且任务自动出现（测试超时 90 秒）；同时验证服务端 settings KV 出现相同的 `syncCount` 与 `lastTimerTick` 心跳，且其他客户端不将这两个键报告为未知设置。 |
| 6. 另一端修改、冲突副本处理 | A 离线改标题、B 在线改同一任务并同步；A 恢复同步后原记录为 B 版本，生成冲突副本；设置页显示副本名称，点击“导入为新任务”后两端与服务端均有新任务且副本被删除。随后重复一次冲突并点击“删除副本”：确认后两端的冲突副本均消失，本地版本不会被导入。 |
| 7. Token 吊销/轮换提示 | 先用无效 Token 自动验证 `auth_error`、提示与恢复；测试结束后由 Token 管理员在管理台吊销测试 Token，再执行 `node tests/sync/run.mjs --auth-only` 验证真实吊销。 |
| 8. Service Worker 无异常、存储无泄漏 | 页面错误捕获为 0；`tests/sync/run.mjs` 扫描 `chrome.storage.local` 全部键，断言 Token 只出现在 `ext-work-todo:dataroost:config`，且在状态、业务状态、Options/Popup DOM 中不存在。 |

说明：`chrome.storage.local` 中专用配置键保存 Token 是后台被唤醒后认证所必需的（接入指南第 4.1 节），“无明文 Token 泄漏”在本项目中指不泄漏到其他存储键、同步状态、页面 DOM、日志、导出文件或仓库。

## 8. 手工配置步骤（Popup + Options）

1. `chrome://extensions` 开启开发者模式 → 加载已解压的扩展程序 → 选择仓库目录。
2. 扩展会自动打开设置页。填写 Token，保持默认地址与集合名，点击“保存并连接”。
3. 如需自定义服务地址：必须是仅含协议、主机、端口的 origin（例如 `https://dataroost.example.com`），不能包含路径、查询串或账号密码。保存时在浏览器弹出的权限提示中允许对应来源；使用非本机 `http://` 时会显示明文传输警告。
4. 保存成功后设置页状态显示“已同步”，`待同步 0 条`，定时同步次数随周期增长。
5. 若状态为“待选择接入策略”，在“首次接入”卡片中选择“合并两边数据”或经二次确认的“以服务器为准”。
6. 在 Popup 中新增/编辑任务，等待自动同步或到设置页点击“立即同步”；另一端（另一个浏览器 profile 或管理台）应看到变化。
7. 要清除测试数据，可在管理台删除两个测试集合中的记录；扩展端重新配置前请确认保留策略。

## 9. 已知验证边界

- 没有可用的真实 DataRoost 服务或 Token 时，`npm run test:sync` 无法运行；CI 只运行不依赖服务的校验、单元测试、E2E 与打包。
- `payload_too_large` 需要超过 512 KiB 的合法 JSON 记录才能由服务端触发；UI 的文本上限低于该阈值，因此该分支通过代码路径与错误映射实现，未作为自动化用例实测。
- 墓碑清理水位线推进触发的 `resync_required` 依赖服务端保留期/维护任务；自动化测试通过把本地集合游标置于服务端 head 之后来触发同一 `resync_required` 全量重同步流程。
