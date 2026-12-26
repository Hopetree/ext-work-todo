import {
  DomainError,
  applyCommand,
  importConflictAsEntity,
  listToDoc,
  normalizeSettingForStorage,
  taskToDoc,
} from './src/domain.js'
import {
  STORAGE_KEYS,
  configFingerprint,
  hostPermissionPattern,
  isConfigured,
  normalizeStoredConfig,
  prepareConfigForSave,
  sameConnectionTarget,
  sanitizeConfigForUi,
} from './src/config.js'
import {
  aggregateStats,
  applyBusinessDiff,
  fullSeedOps,
  mergeIssues,
  normalizeState,
  queueDocDelete,
  reconcileReplica,
  removePendingOp,
} from './src/sync-core.js'
import { adapters, createClient, createSyncedStorage } from './vendor/dataroost-sync.esm.js'

const ALARM_PERIODIC = 'ext-work-todo:periodic-sync'
const MSG = Object.freeze({
  snapshot: 'ext-work-todo:snapshot',
  getSnapshot: 'ext-work-todo:get-snapshot',
  command: 'ext-work-todo:command',
  saveConfig: 'ext-work-todo:dataroost:save-config',
  initialize: 'ext-work-todo:dataroost:initialize',
  syncNow: 'ext-work-todo:dataroost:sync-now',
  importConflict: 'ext-work-todo:dataroost:import-conflict',
  deleteConflict: 'ext-work-todo:dataroost:delete-conflict',
  retryFailed: 'ext-work-todo:dataroost:retry-failed',
})
const DEBOUNCE_MS = 900
const TERMINAL_AUTO_STATES = new Set(['needs_strategy', 'auth_error', 'permission_missing', 'blocked'])
const AUTH_CODES = new Set(['auth_error', 'unauthorized', 'token_expired', 'invalid_token'])
const BLOCKED_CODES = new Set(['forbidden', 'collection_mode_mismatch', 'protocol_mismatch'])

let queue = Promise.resolve()
let sdkCache = null
let debounceTimer = null

/* -------------------------------------------------------------------------- */
/* Small utilities                                                             */
/* -------------------------------------------------------------------------- */

function enqueue(task) {
  const run = queue.then(task, task)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function nowIso() {
  return new Date().toISOString()
}

function formatLocalDateTime(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function codeError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function redact(text, secrets = []) {
  let output = String(text ?? '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) {
      output = output.replaceAll(secret, '[redacted-token]')
    }
  }
  return output.replace(/dr_[A-Za-z0-9_-]{6,}/g, 'dr_[redacted]').slice(0, 400)
}

function friendlyMessage(code) {
  switch (code) {
    case 'auth_error':
    case 'unauthorized':
    case 'token_expired':
    case 'invalid_token':
      return 'Token 无效、已过期、被吊销或已轮换，请在管理页重新填写 Token'
    case 'forbidden':
      return 'Token 无权访问指定集合，请检查 Token 的集合白名单与集合名'
    case 'collection_mode_mismatch':
      return '集合模式不一致：数据集合必须为 doc，设置集合必须为 kv（集合模式创建后不可修改）'
    case 'protocol_mismatch':
      return '扩展内置 SDK 与服务端协议版本不兼容'
    case 'network_error':
      return '无法连接 DataRoost 服务，请检查服务是否启动、地址与网络'
    case 'permission_missing':
      return '缺少访问该 DataRoost 地址的主机权限，请在管理页重新保存并允许权限'
    case 'strategy_required':
      return '本地与服务器都已有数据，需要选择首次接入策略'
    case 'invalid_payload':
      return '记录内容未通过服务端校验，请修改后重试'
    case 'payload_too_large':
      return '单条记录超过服务端大小限制，请精简后重试'
    default:
      return '同步失败，请稍后重试'
  }
}

function sanitizeError(error, secrets = []) {
  const code = typeof error?.code === 'string' && error.code ? error.code : 'error'
  const rawMessage = redact(error?.message ?? '同步失败', secrets)
  let message = friendlyMessage(code)
  if (!message || message === '同步失败，请稍后重试') {
    message = rawMessage || '同步失败，请稍后重试'
  } else if (rawMessage && rawMessage !== message) {
    message = `${message}（${rawMessage}）`
  }
  return { code, message, at: nowIso() }
}

function classifyCode(code, message = '') {
  if (AUTH_CODES.has(code)) return 'auth_error'
  if (code === 'permission_missing') return 'permission_missing'
  if (code === 'strategy_required') return 'needs_strategy'
  if (BLOCKED_CODES.has(code)) return 'blocked'
  if (
    code === 'network_error' ||
    code === 'TypeError' ||
    /failed to fetch|networkerror|network error|load failed|timed? ?out/i.test(String(message))
  ) {
    return 'offline'
  }
  return 'error'
}

/* -------------------------------------------------------------------------- */
/* Persistence                                                                 */
/* -------------------------------------------------------------------------- */

async function readConfig() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.config)
  return normalizeStoredConfig(stored[STORAGE_KEYS.config])
}

async function writeConfig(config) {
  await chrome.storage.local.set({ [STORAGE_KEYS.config]: config })
}

async function readState() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.state)
  return normalizeState(stored[STORAGE_KEYS.state])
}

async function writeState(state) {
  await chrome.storage.local.set({ [STORAGE_KEYS.state]: state })
}

function defaultStatus(config) {
  return {
    state: isConfigured(config) ? 'idle' : 'unconfigured',
    configured: isConfigured(config),
    baseUrl: config.baseUrl,
    dataCollection: config.dataCollection,
    settingsCollection: config.settingsCollection,
    intervalMinutes: config.intervalMinutes,
    initialized: false,
    lastSyncAt: null,
    lastTrigger: null,
    lastSummary: null,
    lastError: null,
    warnings: [],
    needsStrategy: [],
    timerSyncCount: 0,
    lastTimerSyncAt: null,
    pendingCount: 0,
    failedCount: 0,
    conflictCount: 0,
    issueCount: 0,
    updatedAt: nowIso(),
  }
}

async function loadStatus(config) {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.status)
  const raw = stored[STORAGE_KEYS.status]
  const base = defaultStatus(config)
  if (!raw || typeof raw !== 'object') return base
  const sameTarget =
    raw.baseUrl === config.baseUrl &&
    raw.dataCollection === config.dataCollection &&
    raw.settingsCollection === config.settingsCollection
  if (!sameTarget && isConfigured(config)) return base
  return {
    ...base,
    ...raw,
    configured: isConfigured(config),
    baseUrl: config.baseUrl,
    dataCollection: config.dataCollection,
    settingsCollection: config.settingsCollection,
    intervalMinutes: config.intervalMinutes,
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
    needsStrategy: Array.isArray(raw.needsStrategy) ? raw.needsStrategy : [],
    updatedAt: raw.updatedAt || base.updatedAt,
  }
}

async function writeStatus(config, status) {
  const next = {
    ...defaultStatus(config),
    ...status,
    configured: isConfigured(config),
    baseUrl: config.baseUrl,
    dataCollection: config.dataCollection,
    settingsCollection: config.settingsCollection,
    intervalMinutes: config.intervalMinutes,
    updatedAt: nowIso(),
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.status]: next })
  return next
}

/* -------------------------------------------------------------------------- */
/* Permissions and alarms                                                      */
/* -------------------------------------------------------------------------- */

async function hasHostPermission(config) {
  try {
    return await chrome.permissions.contains({ origins: [hostPermissionPattern(config.baseUrl)] })
  } catch {
    return false
  }
}

async function ensureAlarmForConfig(config, force = false) {
  try {
    if (!isConfigured(config)) {
      await chrome.alarms.clear(ALARM_PERIODIC)
      return
    }
    const existing = await chrome.alarms.get(ALARM_PERIODIC)
    if (force || !existing || existing.periodInMinutes !== config.intervalMinutes) {
      await chrome.alarms.create(ALARM_PERIODIC, {
        delayInMinutes: config.intervalMinutes,
        periodInMinutes: config.intervalMinutes,
      })
    }
  } catch {
    // Alarm setup failure is surfaced indirectly by the missing schedule; sync itself still works.
  }
}

/* -------------------------------------------------------------------------- */
/* Snapshot and broadcast                                                      */
/* -------------------------------------------------------------------------- */

async function buildSnapshot() {
  const [config, state] = await Promise.all([readConfig(), readState()])
  const status = await loadStatus(config)
  let alarm = null
  try {
    alarm = await chrome.alarms.get(ALARM_PERIODIC)
  } catch {
    alarm = null
  }
  const appPending = state.pendingOps.length
  const snapshotStatus = {
    ...status,
    pendingCount: (Number(status.pendingCount) || 0) + appPending,
    conflictCount: state.conflicts.length,
    issueCount: state.issues.length,
    scheduled: Boolean(alarm),
  }
  return {
    app: {
      lists: state.lists,
      tasks: state.tasks,
      settings: state.settings,
      conflicts: state.conflicts,
      issues: state.issues,
    },
    config: sanitizeConfigForUi(config),
    status: snapshotStatus,
    permissions: {
      defaultOrigin: 'http://127.0.0.1:8654/*',
    },
  }
}

async function broadcastCurrent() {
  const snapshot = await buildSnapshot()
  try {
    await chrome.runtime.sendMessage({ type: MSG.snapshot, snapshot })
  } catch {
    // No open popup/options page is a normal situation.
  }
  return snapshot
}

/* -------------------------------------------------------------------------- */
/* SDK lifecycle                                                               */
/* -------------------------------------------------------------------------- */

function adapterNamesFor(config) {
  const fingerprint = configFingerprint(config)
  return {
    fingerprint,
    data: `ext-work-todo-data-${fingerprint}`,
    settings: `ext-work-todo-settings-${fingerprint}`,
  }
}

function sdkStateStorageKeys(config) {
  const names = adapterNamesFor(config)
  return [`dataroost:${names.data}:state`, `dataroost:${names.settings}:state`]
}

function compactSdkEvent(event, token) {
  if (!event || typeof event !== 'object') return null
  if (event.type === 'conflict') {
    return {
      type: 'conflict',
      collection: event.collection,
      id: event.id,
      conflictId: event.conflictId,
      status: event.status,
      at: event.at || nowIso(),
    }
  }
  if (event.type === 'error') {
    const code = typeof event.error?.code === 'string' ? event.error.code : 'error'
    return {
      type: 'error',
      collection: event.collection,
      id: event.id,
      code,
      message: redact(event.error?.message ?? friendlyMessage(code), [token]),
      retryable: Boolean(event.error?.retryable),
      at: event.at || nowIso(),
    }
  }
  return null
}

async function createSdk(config) {
  const names = adapterNamesFor(config)
  const dataClient = await createClient({
    baseUrl: config.baseUrl,
    token: config.token,
    storage: adapters.chromeStorage({ name: names.data }),
    collections: { [config.dataCollection]: 'doc' },
    maxRetries: 1,
    retryBaseDelayMs: 400,
  })
  const data = dataClient.collection(config.dataCollection)
  const kv = await createSyncedStorage({
    collection: config.settingsCollection,
    storage: adapters.chromeStorage({ name: names.settings }),
    baseUrl: config.baseUrl,
    token: config.token,
    maxRetries: 1,
    retryBaseDelayMs: 400,
  })
  const sdk = {
    fingerprint: names.fingerprint,
    token: config.token,
    dataClient,
    data,
    kv,
    events: [],
  }
  const onEvent = (event) => {
    const compact = compactSdkEvent(event, config.token)
    if (!compact) return
    sdk.events.push(compact)
    if (sdk.events.length > 80) sdk.events.shift()
  }
  data.subscribe(onEvent)
  if (typeof kv.subscribe === 'function') kv.subscribe(onEvent)
  return sdk
}

function clearSdkCache() {
  sdkCache = null
}

async function getSdk(config) {
  const fingerprint = configFingerprint(config)
  if (sdkCache && sdkCache.fingerprint === fingerprint && sdkCache.token === config.token) {
    return sdkCache.promise
  }
  const entry = { fingerprint, token: config.token, promise: null, value: null }
  const promise = createSdk(config)
    .then((sdk) => {
      entry.value = sdk
      return sdk
    })
    .catch((error) => {
      if (sdkCache === entry) sdkCache = null
      throw error
    })
  entry.promise = promise
  sdkCache = entry
  return promise
}

async function safeStats(sdk) {
  if (!sdk) return null
  try {
    const [dataStats, kvStats] = await Promise.all([sdk.data.stats(), sdk.kv.stats()])
    return aggregateStats(dataStats, kvStats)
  } catch {
    return null
  }
}

/* -------------------------------------------------------------------------- */
/* Projection journal and replica initialization / reconciliation             */
/* -------------------------------------------------------------------------- */

function currentDocPayload(state, id) {
  const list = state.lists.find((item) => item.id === id)
  if (list) return listToDoc(list)
  const task = state.tasks.find((item) => item.id === id)
  if (task) return taskToDoc(task)
  return null
}

async function flushPendingOps(sdk) {
  let state = await readState()
  let guard = 0
  while (state.pendingOps.length > 0) {
    guard += 1
    if (guard > 5000) throw codeError('projection_stalled', '待同步操作过多，已停止本轮投影')
    const op = state.pendingOps[0]
    if (op.kind === 'doc') {
      if (op.op === 'put') {
        const payload = currentDocPayload(state, op.id)
        if (payload) await sdk.data.put(op.id, payload)
        else if (typeof op.id === 'string' && op.id.includes('~conflict~')) await sdk.data.delete(op.id)
      } else {
        await sdk.data.delete(op.id)
      }
    } else if (op.kind === 'kv') {
      if (op.op === 'set' && typeof state.settings?.[op.key] === 'string') {
        await sdk.kv.setItem(op.key, normalizeSettingForStorage(op.key, state.settings[op.key]))
      } else {
        await sdk.kv.removeItem(op.key)
      }
    }
    state = { ...state, pendingOps: removePendingOp(state, op) }
    await writeState(state)
  }
}

async function initializeIfNeeded(sdk, strategy) {
  const summaries = []
  const needsStrategy = []
  const dataStats = await sdk.data.stats()
  const kvStats = await sdk.kv.stats()
  const run = async (name, handle, stats) => {
    if (stats.initialized) return
    try {
      const summary = strategy ? await handle.initialize({ strategy }) : await handle.initialize()
      if (summary && !summary.alreadyInitialized) summaries.push({ collection: name, ...summary })
    } catch (error) {
      if (error?.code === 'strategy_required') needsStrategy.push(name)
      else throw error
    }
  }
  await run('data', sdk.data, dataStats)
  await run('settings', sdk.kv, kvStats)
  return { needsStrategy, summaries }
}

function eventToIssue(event) {
  return {
    code: event.code || 'sync_error',
    message: friendlyMessage(event.code) + (event.message && event.message !== friendlyMessage(event.code) ? `：${event.message}` : ''),
    collection: event.collection === undefined ? undefined : event.collection,
    id: event.id,
    at: event.at || nowIso(),
  }
}

async function reconcileAfterSync(state, sdk, eventErrors) {
  const [docs, kvEntries] = await Promise.all([sdk.data.list(), sdk.kv.entries()])
  const rebuilt = reconcileReplica({ docs, kvEntries, now: nowIso() })
  const eventIssues = eventErrors.map(eventToIssue)
  return {
    ...state,
    lists: rebuilt.lists,
    tasks: rebuilt.tasks,
    settings: rebuilt.settings,
    conflicts: rebuilt.conflicts,
    issues: mergeIssues(rebuilt.issues, eventIssues),
    pendingOps: [],
  }
}

function combineSummaries(initSummaries, dataSync, kvSync) {
  const total = { pulled: 0, pushed: 0, conflicts: 0, resynced: false }
  const add = (summary) => {
    if (!summary || typeof summary !== 'object') return
    total.pulled += Number(summary.pulled) || 0
    total.pushed += Number(summary.pushed) || 0
    total.conflicts += Number(summary.conflicts) || 0
    total.resynced = total.resynced || Boolean(summary.resynced)
  }
  for (const summary of initSummaries) add(summary)
  add(dataSync)
  add(kvSync)
  return total
}

/* -------------------------------------------------------------------------- */
/* Synchronization                                                             */
/* -------------------------------------------------------------------------- */

async function failureStatus(error, config, baseStatus, trigger, sdk, state) {
  const info = sanitizeError(error, [config.token])
  const kind = classifyCode(info.code, error?.message)
  const stats = await safeStats(sdk || sdkCache?.value)
  const nextState = state || (await readState())
  const status = {
    ...baseStatus,
    state: kind,
    configured: true,
    lastTrigger: trigger,
    lastError: info,
    pendingCount: stats ? stats.pendingCount : baseStatus.pendingCount,
    failedCount: stats ? stats.failedCount : baseStatus.failedCount,
    conflictCount: nextState.conflicts.length,
    issueCount: nextState.issues.length,
    warnings: [],
  }
  if (kind === 'auth_error' || kind === 'permission_missing' || kind === 'blocked') {
    clearSdkCache()
  }
  await writeStatus(config, status)
  return broadcastCurrent()
}

async function performSync(trigger, options = {}) {
  const { manual = false, strategy = null, skipGuard = false } = options
  return enqueue(async () => {
    const config = await readConfig()
    let state = await readState()
    let status = await loadStatus(config)
    if (!isConfigured(config)) {
      status = await writeStatus(config, defaultStatus(config))
      return broadcastCurrent()
    }
    if (!manual && !skipGuard && TERMINAL_AUTO_STATES.has(status.state)) {
      return null
    }

    if (trigger === 'timer') {
      status = {
        ...status,
        timerSyncCount: (Number(status.timerSyncCount) || 0) + 1,
        lastTimerSyncAt: nowIso(),
      }
    }
    status = {
      ...status,
      state: 'syncing',
      lastTrigger: trigger,
      lastError: null,
      configured: true,
    }
    status = await writeStatus(config, status)

    if (!(await hasHostPermission(config))) {
      return failureStatus(
        codeError('permission_missing', friendlyMessage('permission_missing')),
        config,
        status,
        trigger,
        null,
        state,
      )
    }

    let sdk = null
    try {
      sdk = await getSdk(config)
      sdk.events.length = 0
      await flushPendingOps(sdk)

      const init = await initializeIfNeeded(sdk, strategy)
      if (init.needsStrategy.length > 0) {
        const ds = await sdk.data.stats()
        const ks = await sdk.kv.stats()
        const stats = aggregateStats(ds, ks)
        await writeStatus(config, {
          ...status,
          state: 'needs_strategy',
          initialized: false,
          needsStrategy: init.needsStrategy,
          lastError: null,
          warnings: [
            {
              code: 'strategy_required',
              message: '本地与服务器都已有数据，请在管理页选择合并或是以服务器为准',
            },
          ],
          pendingCount: stats.pendingCount,
          failedCount: stats.failedCount,
          conflictCount: state.conflicts.length,
          issueCount: state.issues.length,
        })
        return broadcastCurrent()
      }

      // Durable heartbeat for timer verification: written to the synced KV
      // collection before this round's push so DataRoost admin shows it too.
      if (trigger === 'timer') {
        await sdk.kv.setItem('syncCount', String(Number(status.timerSyncCount) || 0))
        await sdk.kv.setItem('lastTimerTick', formatLocalDateTime())
      }

      const dataSync = await sdk.data.sync()
      const kvSync = await sdk.kv.sync()
      const events = sdk.events.splice(0)
      const errorEvents = events.filter((event) => event.type === 'error')
      const blockingEvent = errorEvents.find(
        (event) => classifyCode(event.code, event.message) === 'auth_error' || classifyCode(event.code, event.message) === 'blocked',
      )
      if (blockingEvent) {
        const blockingError = codeError(blockingEvent.code, blockingEvent.message)
        throw blockingError
      }

      state = await reconcileAfterSync(state, sdk, errorEvents)
      await writeState(state)

      const stats = (await safeStats(sdk)) || { initialized: true, pendingCount: 0, failedCount: 0 }
      const summary = combineSummaries(init.summaries, dataSync, kvSync)
      const warnings = errorEvents.map((event) => ({
        code: event.code,
        message: friendlyMessage(event.code) + (event.message && event.message !== friendlyMessage(event.code) ? `：${event.message}` : ''),
        retryable: Boolean(event.retryable),
        collection: event.collection,
        id: event.id,
      }))
      let lastError = null
      if (errorEvents.length > 0) {
        const first = errorEvents[0]
        lastError = {
          code: first.code,
          message: friendlyMessage(first.code) + (first.message && first.message !== friendlyMessage(first.code) ? `（${first.message}）` : ''),
          at: first.at || nowIso(),
        }
      }
      await writeStatus(config, {
        ...status,
        state: 'synced',
        initialized: Boolean(stats.initialized),
        needsStrategy: [],
        lastSyncAt: nowIso(),
        lastTrigger: trigger,
        lastSummary: summary,
        lastError,
        warnings,
        pendingCount: stats.pendingCount,
        failedCount: stats.failedCount,
        conflictCount: state.conflicts.length,
        issueCount: state.issues.length,
      })
      return broadcastCurrent()
    } catch (error) {
      if (sdk) sdk.events.length = 0
      const current = await readState()
      return failureStatus(error, config, status, trigger, sdk, current)
    }
  })
}

function scheduleAutoSync(delay = DEBOUNCE_MS) {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void performSync('change', { manual: false }).catch(() => undefined)
  }, delay)
}

/* -------------------------------------------------------------------------- */
/* Commands and conflict actions                                               */
/* -------------------------------------------------------------------------- */

function requireCommand(type) {
  if (typeof type !== 'string' || !type) throw codeError('invalid_request', '缺少操作类型')
}

async function handleCommand(type, payload) {
  requireCommand(type)
  return enqueue(async () => {
    const [previous, config] = await Promise.all([readState(), readConfig()])
    const now = nowIso()
    let outcome
    try {
      outcome = applyCommand(previous, type, asObject(payload), { now })
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw error
    }
    const nextCore = outcome.state
    const next = {
      ...nextCore,
      // Without a DataRoost target there is nothing to project; a later config save seeds everything.
      pendingOps: isConfigured(config) ? applyBusinessDiff(previous, nextCore, now) : [],
    }
    await writeState(next)
    scheduleAutoSync()
    const snapshot = await broadcastCurrent()
    return { result: outcome.result || {}, snapshot }
  })
}

async function handleImportConflict(payload) {
  return enqueue(async () => {
    const previous = await readState()
    const now = nowIso()
    const conflictId = asObject(payload).conflictId
    const outcome = importConflictAsEntity(
      previous,
      { conflictId, targetListId: asObject(payload).targetListId },
      { now },
    )
    const nextCore = {
      ...outcome.state,
      pendingOps: queueDocDelete(outcome.state, conflictId, now),
    }
    const next = { ...nextCore, pendingOps: applyBusinessDiff(previous, nextCore, now) }
    await writeState(next)
    scheduleAutoSync()
    const snapshot = await broadcastCurrent()
    return { result: outcome.result, snapshot }
  })
}

async function handleDeleteConflict(payload) {
  return enqueue(async () => {
    const previous = await readState()
    const now = nowIso()
    const conflictId = asObject(payload).conflictId
    if (typeof conflictId !== 'string' || !previous.conflicts.some((item) => item.id === conflictId)) {
      throw codeError('conflict_not_found', '冲突副本不存在，可能已被处理')
    }
    const next = {
      ...previous,
      conflicts: previous.conflicts.filter((item) => item.id !== conflictId),
      pendingOps: queueDocDelete(previous, conflictId, now),
    }
    await writeState(next)
    scheduleAutoSync()
    const snapshot = await broadcastCurrent()
    return { result: { conflictId }, snapshot }
  })
}

async function handleRetryFailed() {
  const config = await readConfig()
  if (!isConfigured(config)) throw codeError('config_missing', '尚未配置 DataRoost，无需重试同步')
  if (!(await hasHostPermission(config))) {
    return performSync('manual', { manual: true })
  }
  await enqueue(async () => {
    try {
      const sdk = await getSdk(config)
      await sdk.data.retryFailed()
      if (sdk.kv?.handle && typeof sdk.kv.handle.retryFailed === 'function') {
        await sdk.kv.handle.retryFailed()
      } else if (sdk.kv?.client && typeof sdk.kv.client.retryFailed === 'function') {
        await sdk.kv.client.retryFailed(config.settingsCollection)
      }
    } catch {
      // The following sync reports a sanitized error if the client still cannot be created.
    }
  })
  const snapshot = await performSync('manual', { manual: true })
  return { snapshot }
}

/* -------------------------------------------------------------------------- */
/* Configuration and explicit initialization                                   */
/* -------------------------------------------------------------------------- */

async function saveConfigAndSync(input) {
  await enqueue(async () => {
    const previousConfig = await readConfig()
    const previousStatus = await loadStatus(previousConfig)
    const nextConfig = prepareConfigForSave(input, isConfigured(previousConfig) ? previousConfig : null)
    const targetChanged =
      !isConfigured(previousConfig) || !sameConnectionTarget(previousConfig, nextConfig)
    const tokenChanged = previousConfig.token !== nextConfig.token
    const now = nowIso()

    if (targetChanged) {
      const oldKeys = isConfigured(previousConfig) ? sdkStateStorageKeys(previousConfig) : []
      if (oldKeys.length > 0) {
        try {
          await chrome.storage.local.remove(oldKeys)
        } catch {
          // Stale adapter state is harmless because namespaces are fingerprinted.
        }
      }
      const previousState = await readState()
      await writeState({
        ...previousState,
        pendingOps: fullSeedOps(previousState, now),
        conflicts: [],
        issues: [],
      })
    }

    await writeConfig(nextConfig)
    clearSdkCache()
    await ensureAlarmForConfig(nextConfig, true)
    const nextStatus = defaultStatus(nextConfig)
    nextStatus.state = 'idle'
    if (!targetChanged) {
      nextStatus.timerSyncCount = Number(previousStatus.timerSyncCount) || 0
      nextStatus.lastTimerSyncAt = previousStatus.lastTimerSyncAt || null
    }
    if (!tokenChanged && !targetChanged) {
      // Saving only the interval keeps the existing status summary visible until the next sync.
      nextStatus.lastSyncAt = previousStatus.lastSyncAt || null
      nextStatus.lastSummary = previousStatus.lastSummary || null
    }
    await writeStatus(nextConfig, nextStatus)
  })
  await performSync('config', { manual: true, skipGuard: true })
  return broadcastCurrent()
}

async function initializeWithStrategy(strategy) {
  if (strategy !== 'merge' && strategy !== 'server-wins') {
    throw codeError('invalid_strategy', '首次接入策略必须是 merge 或 server-wins')
  }
  const config = await readConfig()
  if (!isConfigured(config)) throw codeError('config_missing', '尚未配置 DataRoost 客户端')
  const snapshot = await performSync('initialize', { manual: true, skipGuard: true, strategy })
  return snapshot || broadcastCurrent()
}

/* -------------------------------------------------------------------------- */
/* Background triggers                                                         */
/* -------------------------------------------------------------------------- */

async function ensureBootState() {
  await enqueue(async () => {
    const config = await readConfig()
    await ensureAlarmForConfig(config, false)
    const stored = await chrome.storage.local.get(STORAGE_KEYS.status)
    if (!stored[STORAGE_KEYS.status]) {
      await writeStatus(config, defaultStatus(config))
    }
  })
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== ALARM_PERIODIC) return
  void performSync('timer', { manual: false }).catch(() => undefined)
})

chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    try {
      await ensureBootState()
      const config = await readConfig()
      if (isConfigured(config)) {
        await performSync('install', { manual: false })
      }
      if (details?.reason === 'install') {
        try {
          await chrome.runtime.openOptionsPage()
        } catch {
          // The options page is still reachable from the popup.
        }
      }
    } catch {
      // Errors are stored in the sanitized sync status.
    }
  })()
})

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    try {
      await ensureBootState()
      const config = await readConfig()
      if (isConfigured(config)) await performSync('startup', { manual: false })
    } catch {
      // Errors are stored in the sanitized sync status.
    }
  })()
})

async function handleMessage(message) {
  const data = asObject(message)
  switch (data.type) {
    case MSG.getSnapshot: {
      const config = await readConfig()
      await ensureAlarmForConfig(config, false)
      return { snapshot: await buildSnapshot() }
    }
    case MSG.command: {
      const outcome = await handleCommand(data.command, data.payload)
      return outcome
    }
    case MSG.saveConfig: {
      const snapshot = await saveConfigAndSync(data.config)
      return { snapshot }
    }
    case MSG.initialize: {
      const snapshot = await initializeWithStrategy(data.strategy)
      return { snapshot }
    }
    case MSG.syncNow: {
      await performSync('manual', { manual: true, skipGuard: true })
      return { snapshot: await broadcastCurrent() }
    }
    case MSG.importConflict: {
      return handleImportConflict(data)
    }
    case MSG.deleteConflict: {
      return handleDeleteConflict(data)
    }
    case MSG.retryFailed: {
      return handleRetryFailed()
    }
    default:
      throw codeError('invalid_request', `未知消息类型：${String(data.type || '')}`)
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type === MSG.snapshot) return false
  handleMessage(message)
    .then((result) => sendResponse({ ok: true, ...(result || {}) }))
    .catch((error) => {
      const info =
        error instanceof DomainError || error?.code
          ? { code: String(error.code || 'error'), message: String(error.message || '操作失败') }
          : { code: 'error', message: String(error?.message || '操作失败') }
      sendResponse({ ok: false, error: info })
    })
  return true
})

void ensureBootState().catch(() => undefined)
