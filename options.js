import {
  DEFAULT_INTERVAL_MINUTES,
  hostPermissionPattern,
  isInsecureRemoteBaseUrl,
  normalizeBaseUrl,
  validateInterval,
} from './src/config.js'
import {
  BACKUP_MAX_BYTES,
  createDataBackup,
  effectiveDefaultPriority,
  effectiveProjectName,
  parseDataBackup,
  validateProjectName,
} from './src/domain.js'
import { MSG, clear, formatDateTime, h, localDateKey, send, sendCommand, showToast } from './src/ui-shared.js'
import { enhanceSelects } from './src/custom-select.js'

const byId = (id) => document.getElementById(id)

const TAB_NAMES = ['preferences', 'backup', 'sync', 'connection']
const tabButtons = [...document.querySelectorAll('.options-tab[data-tab]')]
const tabPanels = [...document.querySelectorAll('.options-panel[data-panel]')]

const elements = {
  loadError: byId('load-error'),
  defaultPriority: byId('default-priority'),
  projectNameForm: byId('project-name-form'),
  projectName: byId('project-name'),
  saveProjectNameBtn: byId('save-project-name-btn'),
  projectNameError: byId('project-name-error'),
  backupSummary: byId('backup-summary'),
  backupError: byId('backup-error'),
  exportJsonBtn: byId('export-json-btn'),
  importJsonBtn: byId('import-json-btn'),
  importJsonInput: byId('import-json-input'),
  importJsonDialog: byId('import-json-dialog'),
  importJsonSummary: byId('import-json-summary'),
  importJsonConfirm: byId('import-json-confirm'),
  syncStateBadge: byId('sync-state-badge'),
  statusTimerBig: byId('status-timer-big'),
  statusLastSync: byId('status-last-sync'),
  statusTrigger: byId('status-trigger'),
  statusLastTimer: byId('status-last-timer'),
  statusAlarmState: byId('status-alarm-state'),
  statusIntervalBig: byId('status-interval-big'),
  statusQueueBrief: byId('status-queue-brief'),
  syncConsole: byId('sync-console'),
  statusError: byId('status-error'),
  statusWarning: byId('status-warning'),
  refreshStatusBtn: byId('refresh-status-btn'),
  form: byId('dataroost-form'),
  baseUrl: byId('base-url'),
  token: byId('token'),
  toggleTokenBtn: byId('toggle-token-btn'),
  tokenHelp: byId('token-help'),
  dataCollection: byId('data-collection'),
  settingsCollection: byId('settings-collection'),
  interval: byId('interval'),
  urlWarning: byId('url-warning'),
  configError: byId('config-error'),
  saveConfigBtn: byId('save-config-btn'),
  syncNowBtn: byId('sync-now-btn'),
  strategyCard: byId('strategy-card'),
  strategyCollections: byId('strategy-collections'),
  chooseMergeBtn: byId('choose-merge-btn'),
  chooseServerWinsBtn: byId('choose-server-wins-btn'),
  serverWinsDialog: byId('server-wins-dialog'),
  serverWinsCheck: byId('server-wins-check'),
  serverWinsConfirm: byId('server-wins-confirm'),
  conflictsEmpty: byId('conflicts-empty'),
  conflictsList: byId('conflicts-list'),
  issuesEmpty: byId('issues-empty'),
  issuesList: byId('issues-list'),
  failedActions: byId('failed-actions'),
  retryFailedBtn: byId('retry-failed-btn'),
  tabConnectionBadge: byId('tab-connection-badge'),
  tabSyncBadge: byId('tab-sync-badge'),
  tabs: tabButtons,
  panels: tabPanels,
  versionBadge: byId('version-badge'),
  versionText: byId('version-text'),
  toast: byId('toast'),
}

const STATE_LABELS = {
  unconfigured: '未配置同步',
  idle: '同步待命',
  syncing: '同步中…',
  synced: '已同步',
  offline: '离线',
  needs_strategy: '待选择接入策略',
  auth_error: '需重新配置 Token',
  permission_missing: '缺少主机权限',
  blocked: '同步受阻',
  error: '同步异常',
}

const TRIGGER_LABELS = {
  config: '保存配置',
  install: '扩展安装',
  startup: '浏览器启动',
  timer: '周期定时',
  change: '数据变化',
  manual: '手动同步',
  initialize: '首次接入',
}

const CONFLICT_KIND_LABELS = {
  task: '任务冲突副本',
  list: '列表冲突副本',
  unknown: '未知冲突副本',
}

let snapshot = null
let busy = false
let formDirty = false
let projectNameDirty = false
let backupBusy = false
let pendingImport = null
let activeTab = 'preferences'

function toast(message, kind = 'info', duration = 2800) {
  showToast(elements.toast, message, kind, duration)
}

function normalizeTab(tab) {
  const candidate = tab === 'conflicts' ? 'sync' : tab
  return TAB_NAMES.includes(candidate) ? candidate : 'preferences'
}

function tabFromLocation() {
  return normalizeTab(location.hash.replace(/^#/, ''))
}

function selectOptionsTab(tab, { focus = false, updateHash = true, scroll = false } = {}) {
  const target = normalizeTab(tab)
  activeTab = target
  for (const button of elements.tabs) {
    const selected = button.dataset.tab === target
    button.classList.toggle('is-active', selected)
    button.setAttribute('aria-selected', selected ? 'true' : 'false')
    button.tabIndex = selected ? 0 : -1
    if (selected && focus) button.focus()
  }
  for (const panel of elements.panels) {
    panel.hidden = panel.dataset.panel !== target
  }
  if (updateHash) {
    const nextHash = `#${target}`
    if (location.hash !== nextHash) history.replaceState(null, '', nextHash)
  }
  if (scroll) window.scrollTo({ top: 0 })
}

function applySnapshot(next) {
  if (!next) return
  snapshot = next
  render()
}

function setBusy(value) {
  busy = value
  if (snapshot) render()
  updateServerWinsConfirm()
}

function render() {
  if (!snapshot) return
  renderPreferences()
  renderBackup()
  renderConfigForm()
  renderStatus()
  renderStrategy()
  renderConflicts()
  renderIssues()
  renderTabBadges()
  renderButtons()
}

function renderPreferences() {
  if (document.activeElement !== elements.defaultPriority) {
    elements.defaultPriority.value = effectiveDefaultPriority(snapshot.app.settings)
  }
  if (!projectNameDirty && document.activeElement !== elements.projectName) {
    elements.projectName.value = effectiveProjectName(snapshot.app.settings)
  }
}

function renderBackup() {
  const { lists, tasks } = snapshot.app
  const deletedLists = lists.filter((list) => list.deletedAt).length
  const archivedTasks = tasks.filter((task) => task.archived).length
  elements.backupSummary.textContent = `当前数据：${lists.length} 个列表（已删除 ${deletedLists} 个）、${tasks.length} 个任务（已归档 ${archivedTasks} 个）。`
}

function showBackupError(message) {
  elements.backupError.textContent = message
  elements.backupError.hidden = !message
}

function renderConfigForm() {
  const { config } = snapshot
  elements.token.placeholder = config.hasToken ? '已保存 Token，留空则保持不变' : 'dr_...'
  elements.tokenHelp.textContent = config.hasToken
    ? 'Token 已保存在本机专用配置键中，不会回显到页面、日志或导出文件。留空保存表示继续使用当前 Token；如需更换，请输入新的 dr_... Token。'
    : 'Token 只保存在本机 chrome.storage.local 的专用配置键中，保存后不再回显。请填写 DataRoost 管理台创建的 dr_... 客户端 Token。'
  if (formDirty) {
    updateUrlWarning()
    return
  }
  elements.baseUrl.value = config.baseUrl
  elements.dataCollection.value = config.dataCollection
  elements.settingsCollection.value = config.settingsCollection
  elements.interval.value = String(config.intervalMinutes || DEFAULT_INTERVAL_MINUTES)
  updateUrlWarning()
}

function updateUrlWarning() {
  const value = elements.baseUrl.value.trim()
  if (!value) {
    elements.urlWarning.hidden = true
    return
  }
  try {
    const normalized = normalizeBaseUrl(value)
    if (isInsecureRemoteBaseUrl(normalized)) {
      elements.urlWarning.textContent =
        '该地址使用明文 HTTP 且不是本机地址，Token 与同步数据会在网络中明文传输，建议改用 HTTPS。'
      elements.urlWarning.hidden = false
    } else {
      elements.urlWarning.hidden = true
    }
  } catch {
    // Detailed validation is shown when saving or on blur.
    elements.urlWarning.hidden = true
  }
}

function syncConsoleText(status, state) {
  const summary = status.lastSummary
  const trigger = status.lastTrigger
    ? TRIGGER_LABELS[status.lastTrigger] || status.lastTrigger
    : ''
  return [
    `状态：${STATE_LABELS[state] || state}${trigger ? ` · 触发方式：${trigger}` : ''}`,
    `服务：${status.configured ? status.baseUrl : '未配置（可在“连接配置”标签页中填写）'}`,
    `集合：数据 ${status.dataCollection || '—'}（doc） · 设置 ${status.settingsCollection || '—'}（kv）`,
    `定时：每 ${status.intervalMinutes ?? 1} 分钟 · alarm ${status.scheduled ? '已创建' : '未创建'}`,
    `定时次数：${status.timerSyncCount || 0} · 上次定时触发：${formatDateTime(status.lastTimerSyncAt, true)}`,
    `本地队列：待同步 ${status.pendingCount || 0} 条 · 失败 ${status.failedCount || 0} 条 · 冲突 ${status.conflictCount || 0} 个 · 问题 ${status.issueCount || 0} 个`,
    `最近一轮：拉取 ${summary?.pulled || 0} · 推送 ${summary?.pushed || 0} · 冲突 ${summary?.conflicts || 0}${summary?.resynced ? ' · 已全量重同步' : ''}`,
    `更新时间：${formatDateTime(status.updatedAt, true)}`,
  ].join('\n')
}

function renderStatus() {
  const status = snapshot.status
  const state = status.configured ? status.state : 'unconfigured'
  elements.syncStateBadge.dataset.state = state
  elements.syncStateBadge.textContent = STATE_LABELS[state] || state

  elements.statusTimerBig.textContent = String(status.timerSyncCount || 0)
  elements.statusLastSync.textContent = formatDateTime(status.lastSyncAt, true)
  elements.statusTrigger.textContent = status.lastTrigger
    ? `触发方式：${TRIGGER_LABELS[status.lastTrigger] || status.lastTrigger}`
    : '尚未同步'
  elements.statusLastTimer.textContent = formatDateTime(status.lastTimerSyncAt, true)
  elements.statusAlarmState.textContent = status.scheduled ? 'alarm 已创建' : 'alarm 未创建'
  elements.statusIntervalBig.textContent = `每 ${status.intervalMinutes ?? 1} 分钟`
  elements.statusQueueBrief.textContent = `待同步 ${status.pendingCount || 0} · 冲突 ${status.conflictCount || 0}`
  elements.syncConsole.textContent = syncConsoleText(status, state)

  elements.statusError.hidden = !status.lastError
  elements.statusError.textContent = status.lastError
    ? `${status.lastError.message}${status.lastError.code ? `（${status.lastError.code}）` : ''}`
    : ''

  const warningText =
    state === 'needs_strategy' || !status.lastError
      ? status.warnings?.[0]?.message || ''
      : ''
  elements.statusWarning.hidden = !warningText || warningText === status.lastError?.message
  elements.statusWarning.textContent = warningText
}

function renderStrategy() {
  const { config, status } = snapshot
  const show = config.configured && status.state === 'needs_strategy'
  elements.strategyCard.hidden = !show
  elements.tabConnectionBadge.hidden = !show
  if (!show) return
  const names = status.needsStrategy || []
  const labels = names.map((name) =>
    name === 'data'
      ? `数据集合 ${config.dataCollection}（doc）`
      : name === 'settings'
        ? `设置集合 ${config.settingsCollection}（kv）`
        : name,
  )
  elements.strategyCollections.textContent = `需要选择策略的集合：${labels.join('、') || '同步集合'}`
}

function renderTabBadges() {
  const count = (snapshot.app.conflicts?.length || 0) + (snapshot.app.issues?.length || 0)
  elements.tabSyncBadge.hidden = count === 0
  elements.tabSyncBadge.textContent = String(count)
}

function renderButtons() {
  const { config, status } = snapshot
  elements.saveConfigBtn.disabled = busy
  elements.syncNowBtn.disabled = busy || !config.configured || status.state === 'syncing'
  elements.refreshStatusBtn.disabled = busy || backupBusy
  elements.chooseMergeBtn.disabled = busy
  elements.chooseServerWinsBtn.disabled = busy
  elements.retryFailedBtn.disabled = busy
  elements.exportJsonBtn.disabled = backupBusy
  elements.importJsonBtn.disabled = backupBusy
  elements.importJsonConfirm.disabled = backupBusy
  updateServerWinsConfirm()
}

function conflictSummary(conflict) {
  const payload = conflict.payload
  if (conflict.kind === 'list' && payload && typeof payload.name === 'string') return `列表「${payload.name}」`
  if (conflict.kind === 'task' && payload && typeof payload.title === 'string') return `任务「${payload.title}」`
  if (conflict.valid) return conflict.kind === 'list' ? '列表内容' : '任务内容'
  return '内容不完整或格式无法解析'
}

function renderConflicts() {
  const conflicts = snapshot.app.conflicts || []
  elements.conflictsEmpty.hidden = conflicts.length > 0
  clear(elements.conflictsList)
  for (const conflict of conflicts) {
    const importLabel = conflict.kind === 'list' ? '导入为新列表' : '导入为新任务'
    const item = h(
      'div',
      { class: 'conflict-item', dataset: { conflictId: conflict.id } },
      h(
        'div',
        { class: 'conflict-main' },
        h(
          'div',
          { class: 'conflict-title' },
          h('span', {
            class: `pill ${conflict.kind === 'task' ? 'pill-medium' : conflict.kind === 'list' ? 'pill-low' : 'pill-kind'}`,
            text: CONFLICT_KIND_LABELS[conflict.kind] || CONFLICT_KIND_LABELS.unknown,
          }),
          h('span', { text: conflictSummary(conflict) }),
          conflict.valid ? null : h('span', { class: 'pill pill-high', text: '无法直接导入' }),
        ),
        h('div', {
          class: 'conflict-meta',
          text: `原记录 ${conflict.originalId} · 副本 ${conflict.id} · ${formatDateTime(conflict.at)}`,
        }),
      ),
      h(
        'div',
        { class: 'conflict-actions' },
        h('button', {
          class: 'btn btn-primary',
          type: 'button',
          text: importLabel,
          disabled: busy || !conflict.valid,
          on: { click: () => importConflict(conflict) },
        }),
        h('button', {
          class: 'btn btn-danger-quiet',
          type: 'button',
          text: '删除副本',
          disabled: busy,
          on: { click: () => deleteConflict(conflict) },
        }),
      ),
    )
    elements.conflictsList.appendChild(item)
  }
}

function renderIssues() {
  const issues = snapshot.app.issues || []
  elements.issuesEmpty.hidden = issues.length > 0
  clear(elements.issuesList)
  for (const issue of issues) {
    const collectionLabel = issue.collection === 'settings' ? '设置集合' : '数据集合'
    const metaParts = [collectionLabel]
    if (issue.id) metaParts.push(`记录 ${issue.id}`)
    if (issue.at) metaParts.push(formatDateTime(issue.at))
    elements.issuesList.appendChild(
      h(
        'div',
        { class: 'issue-item' },
        h(
          'div',
          { class: 'issue-main' },
          h(
            'div',
            {},
            h('span', { class: 'issue-code', text: issue.code || 'issue' }),
            h('span', { text: issue.message || '同步问题' }),
          ),
          h('div', { class: 'issue-meta', text: metaParts.join(' · ') }),
        ),
      ),
    )
  }
  elements.failedActions.hidden = !(snapshot.status.failedCount > 0)
}

/* -------------------------------------------------------------------------- */
/* Actions                                                                     */
/* -------------------------------------------------------------------------- */

function showConfigError(message) {
  elements.configError.textContent = message
  elements.configError.hidden = !message
}

function updateServerWinsConfirm() {
  elements.serverWinsConfirm.disabled = busy || !elements.serverWinsCheck.checked
}

async function changeDefaultPriority() {
  const priority = elements.defaultPriority.value
  try {
    const response = await sendCommand('settings:set-default-priority', { priority })
    applySnapshot(response.snapshot)
    toast('默认优先级已保存', 'success')
  } catch (error) {
    elements.defaultPriority.value = effectiveDefaultPriority(snapshot?.app.settings)
    toast(error.message, 'error')
  }
}

function showProjectNameError(message) {
  elements.projectNameError.textContent = message
  elements.projectNameError.hidden = !message
}

async function saveProjectName(event) {
  event.preventDefault()
  showProjectNameError('')
  let name
  try {
    name = validateProjectName(elements.projectName.value)
  } catch (error) {
    showProjectNameError(error.message)
    elements.projectName.focus()
    return
  }
  elements.saveProjectNameBtn.disabled = true
  try {
    const response = await sendCommand('settings:set-project-name', { name })
    projectNameDirty = false
    elements.projectName.value = name
    applySnapshot(response.snapshot)
    toast('Popup 显示名称已保存', 'success')
  } catch (error) {
    showProjectNameError(error.message)
  } finally {
    elements.saveProjectNameBtn.disabled = false
  }
}

function exportJsonBackup() {
  if (!snapshot) return
  showBackupError('')
  try {
    const appVersion = chrome.runtime.getManifest().version
    const backup = createDataBackup(snapshot.app, { appVersion })
    const blob = new Blob([`${JSON.stringify(backup, null, 2)}\n`], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `ext-work-todo-backup-${localDateKey(new Date())}.json`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast('已导出 JSON 备份', 'success')
  } catch (error) {
    showBackupError(`导出失败：${error.message}`)
  }
}

async function handleImportFileSelected(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  showBackupError('')
  if (!file) return
  if (file.size > BACKUP_MAX_BYTES) {
    showBackupError(`备份文件不能超过 ${BACKUP_MAX_BYTES / (1024 * 1024)} MB`)
    return
  }
  let raw
  try {
    raw = JSON.parse(await file.text())
  } catch (error) {
    showBackupError(`无法解析 JSON 文件：${error.message}`)
    return
  }
  let preview
  try {
    preview = parseDataBackup(raw)
  } catch (error) {
    showBackupError(error.message)
    return
  }
  pendingImport = { raw, fileName: file.name }
  const deletedLists = preview.lists.filter((list) => list.deletedAt).length
  const archivedTasks = preview.tasks.filter((task) => task.archived).length
  elements.importJsonSummary.textContent = [
    `文件：${file.name}`,
    `将导入：${preview.lists.length} 个列表（已删除 ${deletedLists} 个）、${preview.tasks.length} 个任务（已归档 ${archivedTasks} 个）、${Object.keys(preview.settings).length} 项设置。`,
    `当前数据：${snapshot?.app.lists.length || 0} 个列表、${snapshot?.app.tasks.length || 0} 个任务；确认后将被替换。`,
  ].join('\n')
  elements.importJsonDialog.showModal()
}

async function confirmImportJson() {
  const pending = pendingImport
  if (!pending || backupBusy) return
  pendingImport = null
  elements.importJsonDialog.close()
  backupBusy = true
  renderButtons()
  try {
    const response = await sendCommand('data:import-backup', { backup: pending.raw })
    applySnapshot(response.snapshot)
    showBackupError('')
    const result = response.result || {}
    toast(`已导入 ${result.listCount || 0} 个列表、${result.taskCount || 0} 个任务`, 'success', 3600)
  } catch (error) {
    showBackupError(error.message)
    toast(error.message, 'error', 3600)
  } finally {
    backupBusy = false
    if (snapshot) renderButtons()
  }
}

async function saveConfig(event) {
  event.preventDefault()
  showConfigError('')
  let normalizedBase
  try {
    normalizedBase = normalizeBaseUrl(elements.baseUrl.value)
  } catch (error) {
    showConfigError(error.message)
    elements.baseUrl.focus()
    return
  }
  const token = elements.token.value.trim()
  if (!token && !snapshot?.config.hasToken) {
    showConfigError('请输入 DataRoost 客户端 Token')
    elements.token.focus()
    return
  }
  let intervalMinutes
  try {
    intervalMinutes = validateInterval(elements.interval.value)
  } catch (error) {
    showConfigError(error.message)
    elements.interval.focus()
    return
  }

  // chrome.permissions.request must run directly from the user's submit gesture.
  let granted = false
  try {
    granted = await chrome.permissions.request({ origins: [hostPermissionPattern(normalizedBase)] })
  } catch (error) {
    showConfigError(`无法申请访问 ${normalizedBase} 的主机权限：${error.message}`)
    return
  }
  if (!granted) {
    showConfigError(
      `未授予访问 ${normalizedBase} 的主机权限，配置未保存且同步不会启用。本地 TODO 功能不受影响。`,
    )
    return
  }

  setBusy(true)
  try {
    const response = await send({
      type: MSG.saveConfig,
      config: {
        baseUrl: normalizedBase,
        token,
        dataCollection: elements.dataCollection.value.trim(),
        settingsCollection: elements.settingsCollection.value.trim(),
        intervalMinutes,
      },
    })
    formDirty = false
    elements.token.value = ''
    elements.token.type = 'password'
    elements.toggleTokenBtn.textContent = '显示'
    elements.toggleTokenBtn.setAttribute('aria-pressed', 'false')
    applySnapshot(response.snapshot)
    const state = response.snapshot.status.state
    if (state === 'needs_strategy') {
      toast('配置已保存，请选择首次接入方式', 'info', 3600)
    } else if (state === 'synced') {
      toast('配置已保存并完成同步', 'success')
    } else if (state === 'syncing') {
      toast('配置已保存，正在同步', 'info')
    } else {
      toast(`配置已保存，当前同步状态：${STATE_LABELS[state] || state}`, 'info', 3600)
    }
  } catch (error) {
    showConfigError(error.message)
    if (error.code === 'invalid_token' || error.code === 'invalid_collection' || error.code === 'invalid_base_url' || error.code === 'invalid_interval') {
      formDirty = true
    }
  } finally {
    setBusy(false)
  }
}

async function refreshStatus() {
  setBusy(true)
  try {
    const response = await send({ type: MSG.getSnapshot })
    applySnapshot(response.snapshot)
    toast('同步状态已刷新', 'success')
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

async function syncNow() {
  setBusy(true)
  try {
    const response = await send({ type: MSG.syncNow })
    applySnapshot(response.snapshot)
    const state = response.snapshot.status.state
    if (state === 'synced') toast('同步完成', 'success')
    else toast(`同步未完成：${STATE_LABELS[state] || state}`, 'error', 3600)
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

async function initializeStrategy(strategy) {
  setBusy(true)
  try {
    const response = await send({ type: MSG.initialize, strategy })
    applySnapshot(response.snapshot)
    const state = response.snapshot.status.state
    if (state === 'synced') {
      toast(strategy === 'merge' ? '已合并本地与服务器数据' : '已采用服务器数据并完成同步', 'success', 3600)
    } else {
      toast(`处理完成，当前同步状态：${STATE_LABELS[state] || state}`, 'info', 3600)
    }
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

async function importConflict(conflict) {
  setBusy(true)
  try {
    const response = await send({ type: MSG.importConflict, conflictId: conflict.id })
    applySnapshot(response.snapshot)
    toast(response.result?.kind === 'list' ? '已导入为新列表' : '已导入为新任务', 'success')
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

async function deleteConflict(conflict) {
  const confirmed = window.confirm(`删除冲突副本「${conflictSummary(conflict)}」？删除后会同步移除服务器上的该副本，且不会导入其内容。`)
  if (!confirmed) return
  setBusy(true)
  try {
    const response = await send({ type: MSG.deleteConflict, conflictId: conflict.id })
    applySnapshot(response.snapshot)
    toast('冲突副本已删除', 'success')
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

async function retryFailed() {
  setBusy(true)
  try {
    const response = await send({ type: MSG.retryFailed })
    applySnapshot(response.snapshot)
    const state = response.snapshot.status.state
    toast(state === 'synced' ? '已重试失败记录' : `重试结束，当前状态：${STATE_LABELS[state] || state}`, state === 'synced' ? 'success' : 'info', 3400)
  } catch (error) {
    toast(error.message, 'error', 3600)
  } finally {
    setBusy(false)
  }
}

/* -------------------------------------------------------------------------- */
/* Event wiring                                                                */
/* -------------------------------------------------------------------------- */

function markFormDirty() {
  formDirty = true
  showConfigError('')
  updateUrlWarning()
}

function handleTabKeydown(event) {
  const currentIndex = elements.tabs.findIndex((tab) => tab.dataset.tab === activeTab)
  if (currentIndex < 0) return
  let nextIndex = currentIndex
  if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % elements.tabs.length
  else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + elements.tabs.length) % elements.tabs.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = elements.tabs.length - 1
  else return
  event.preventDefault()
  const next = elements.tabs[nextIndex]
  selectOptionsTab(next.dataset.tab, { focus: true, scroll: true })
}

function bindEvents() {
  for (const tab of elements.tabs) {
    tab.addEventListener('click', () => selectOptionsTab(tab.dataset.tab, { scroll: true }))
    tab.addEventListener('keydown', handleTabKeydown)
  }
  window.addEventListener('hashchange', () => {
    const next = tabFromLocation()
    if (next !== activeTab) selectOptionsTab(next, { updateHash: false })
  })
  elements.defaultPriority.addEventListener('change', changeDefaultPriority)
  elements.projectNameForm.addEventListener('submit', saveProjectName)
  elements.projectName.addEventListener('input', () => {
    projectNameDirty = true
    showProjectNameError('')
  })
  elements.exportJsonBtn.addEventListener('click', exportJsonBackup)
  elements.importJsonBtn.addEventListener('click', () => {
    showBackupError('')
    elements.importJsonInput.click()
  })
  elements.importJsonInput.addEventListener('change', handleImportFileSelected)
  elements.importJsonConfirm.addEventListener('click', confirmImportJson)
  elements.importJsonDialog.addEventListener('close', () => {
    pendingImport = null
  })
  elements.form.addEventListener('submit', saveConfig)
  elements.syncNowBtn.addEventListener('click', syncNow)
  elements.refreshStatusBtn.addEventListener('click', refreshStatus)

  for (const input of [elements.baseUrl, elements.token, elements.dataCollection, elements.settingsCollection, elements.interval]) {
    input.addEventListener('input', markFormDirty)
    input.addEventListener('change', markFormDirty)
  }

  elements.baseUrl.addEventListener('blur', () => {
    if (!elements.baseUrl.value.trim()) return
    try {
      const normalized = normalizeBaseUrl(elements.baseUrl.value)
      elements.baseUrl.value = normalized
      updateUrlWarning()
    } catch (error) {
      showConfigError(error.message)
    }
  })

  elements.toggleTokenBtn.addEventListener('click', () => {
    const showing = elements.token.type === 'text'
    elements.token.type = showing ? 'password' : 'text'
    elements.toggleTokenBtn.textContent = showing ? '显示' : '隐藏'
    elements.toggleTokenBtn.setAttribute('aria-pressed', showing ? 'false' : 'true')
  })

  elements.chooseMergeBtn.addEventListener('click', () => initializeStrategy('merge'))
  elements.chooseServerWinsBtn.addEventListener('click', () => {
    elements.serverWinsCheck.checked = false
    updateServerWinsConfirm()
    elements.serverWinsDialog.showModal()
  })
  elements.serverWinsCheck.addEventListener('change', updateServerWinsConfirm)
  elements.serverWinsConfirm.addEventListener('click', () => {
    if (!elements.serverWinsCheck.checked) return
    elements.serverWinsDialog.close()
    void initializeStrategy('server-wins')
  })
  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => {
      const dialog = byId(button.dataset.closeDialog)
      if (dialog?.open) dialog.close()
    })
  })
  elements.serverWinsDialog.addEventListener('close', () => {
    elements.serverWinsCheck.checked = false
    updateServerWinsConfirm()
  })

  elements.retryFailedBtn.addEventListener('click', retryFailed)

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MSG.snapshot && message.snapshot) applySnapshot(message.snapshot)
    return false
  })
}

async function init() {
  enhanceSelects()
  bindEvents()
  selectOptionsTab(tabFromLocation(), { updateHash: false })
  try {
    const manifest = chrome.runtime.getManifest()
    elements.versionBadge.textContent = `版本 ${manifest.version}`
    elements.versionText.textContent = `${manifest.name} v${manifest.version}`
  } catch {
    // Keep the static fallback text.
  }
  try {
    const response = await send({ type: MSG.getSnapshot })
    applySnapshot(response.snapshot)
  } catch (error) {
    elements.loadError.textContent = `无法加载扩展状态：${error.message}`
    elements.loadError.hidden = false
  }
}

void init()
