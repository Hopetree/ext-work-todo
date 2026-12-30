import {
  DEFAULT_FILTERS,
  LIMITS,
  PRIORITY_LABELS,
  PROGRESS_BAND_LABELS,
  activeLists,
  allTags,
  countActiveFilters,
  effectiveProjectName,
  archiveToCsv,
  buildWeeklyReport,
  compareTasks,
  isDefaultFilters,
  matchesFilters,
  normalizeFilters,
  normalizeTags,
  progressBand,
  sortedListTasks,
} from './src/domain.js'
import {
  MSG,
  append,
  clear,
  formatDateTime,
  h,
  localDateKey,
  send,
  sendCommand,
  showToast,
} from './src/ui-shared.js'
import { enhanceSelects } from './src/custom-select.js'

const byId = (id) => document.getElementById(id)

const elements = {
  brandName: byId('brand-name'),
  syncChip: byId('sync-chip'),
  syncLabel: byId('sync-label'),
  banner: byId('banner'),
  bannerText: byId('banner-text'),
  bannerAction: byId('banner-action'),
  openOptionsBtn: byId('open-options-btn'),
  addListBtn: byId('add-list-btn'),
  listTree: byId('list-tree'),
  viewTabs: Array.from(document.querySelectorAll('.view-tab')),
  views: {
    tasks: byId('view-tasks'),
    archive: byId('view-archive'),
    report: byId('view-report'),
  },
  tabTaskCount: byId('tab-task-count'),
  tabArchiveCount: byId('tab-archive-count'),
  quickAdd: byId('quick-add'),
  quickAddInput: byId('quick-add-input'),
  taskSearch: byId('task-search'),
  filterToggle: byId('filter-toggle'),
  filterBadge: byId('filter-badge'),
  filterClearBtn: byId('filter-clear-btn'),
  filterPanel: byId('filter-panel'),
  filterPriority: byId('filter-priority'),
  filterCompletion: byId('filter-completion'),
  filterArchive: byId('filter-archive'),
  filterSuspension: byId('filter-suspension'),
  filterTags: byId('filter-tags'),
  filterPanelClear: byId('filter-panel-clear'),
  activeFilters: byId('active-filters'),
  taskSummary: byId('task-summary'),
  taskList: byId('task-list'),
  taskEmpty: byId('task-empty'),
  archiveCount: byId('archive-count'),
  archiveExportBtn: byId('archive-export-btn'),
  archiveSearch: byId('archive-search'),
  archiveListFilter: byId('archive-list-filter'),
  archiveSelectAll: byId('archive-select-all'),
  archiveRestoreTarget: byId('archive-restore-target'),
  archiveBulkRestore: byId('archive-bulk-restore'),
  archiveBulkDelete: byId('archive-bulk-delete'),
  archiveList: byId('archive-list'),
  archiveEmpty: byId('archive-empty'),
  reportText: byId('report-text'),
  reportStatus: byId('report-status'),
  reportRegenerateBtn: byId('report-regenerate-btn'),
  reportCopyBtn: byId('report-copy-btn'),
  toast: byId('toast'),
  taskDialog: byId('task-dialog'),
  taskForm: byId('task-form'),
  taskTitle: byId('task-title'),
  taskListSelect: byId('task-list-select'),
  taskPriority: byId('task-priority'),
  taskDueDate: byId('task-due-date'),
  taskTags: byId('task-tags'),
  taskProgressRange: byId('task-progress-range'),
  taskProgressNumber: byId('task-progress-number'),
  taskProgressLabel: byId('task-progress-label'),
  taskNotes: byId('task-notes'),
  taskFormError: byId('task-form-error'),
  taskSaveBtn: byId('task-save-btn'),
  listDialog: byId('list-dialog'),
  listForm: byId('list-form'),
  listDialogTitle: byId('list-dialog-title'),
  listName: byId('list-name'),
  listFormError: byId('list-form-error'),
  confirmDialog: byId('confirm-dialog'),
  confirmTitle: byId('confirm-title'),
  confirmMessage: byId('confirm-message'),
  confirmOk: byId('confirm-ok'),
}

let snapshot = null
let currentView = 'tasks'
let selectedListId = null
let filters = { ...DEFAULT_FILTERS, tags: [] }
let archiveQuery = ''
let archiveListFilter = 'all'
let archiveRestoreTarget = ''
let archiveSelection = new Set()
let listDialogMode = { type: 'create' }
let editingTaskId = null
let dragTask = null
let dragListId = null
let pendingFocusTaskHandle = null
let pendingFocusProgressTaskId = null
let pendingFocusListHandle = null
let pendingFocusTagKey = null

const reportState = {
  loaded: false,
  baseDraft: null,
  dirty: false,
  saveTimer: null,
}

function toast(message, kind = 'info', duration = 2600) {
  showToast(elements.toast, message, kind, duration)
}

function todayKey() {
  return localDateKey(new Date())
}

function activeState() {
  return snapshot?.app || { lists: [], tasks: [], settings: {}, conflicts: [], issues: [] }
}

function ensureSelectedList() {
  const lists = activeLists(activeState())
  if (!lists.some((list) => list.id === selectedListId)) {
    selectedListId = lists[0]?.id || null
  }
  return lists.find((list) => list.id === selectedListId) || null
}

function normalizeCurrentFilters() {
  return normalizeFilters(filters)
}

function clearDropMarkers() {
  document
    .querySelectorAll('.drop-before, .drop-after')
    .forEach((node) => node.classList.remove('drop-before', 'drop-after'))
}

/* -------------------------------------------------------------------------- */
/* Snapshot handling                                                           */
/* -------------------------------------------------------------------------- */

function applySnapshot(next) {
  if (!next) return
  snapshot = next
  const activeIds = new Set(activeLists(next.app).map((list) => list.id))
  if (selectedListId && !activeIds.has(selectedListId)) selectedListId = null
  const liveArchived = new Set(next.app.tasks.filter((task) => task.archived).map((task) => task.id))
  archiveSelection = new Set([...archiveSelection].filter((id) => liveArchived.has(id)))
  renderAll()
}

async function refreshSnapshot() {
  try {
    const response = await send({ type: MSG.getSnapshot })
    applySnapshot(response.snapshot)
  } catch (error) {
    elements.banner.hidden = false
    elements.banner.dataset.kind = 'danger'
    elements.bannerText.textContent = `无法加载扩展数据：${error.message}`
    elements.bannerAction.hidden = true
  }
}

async function runCommand(command, payload = {}) {
  const response = await sendCommand(command, payload)
  if (response.snapshot) applySnapshot(response.snapshot)
  return response
}

async function commandWithToast(command, payload, successMessage) {
  try {
    const response = await runCommand(command, payload)
    if (successMessage) toast(successMessage, 'success')
    return response
  } catch (error) {
    toast(error.message, 'error', 3600)
    return null
  }
}

function openOptions() {
  chrome.runtime.openOptionsPage().catch(() => {
    toast('无法打开设置页，请从扩展管理页进入“扩展程序选项”', 'error')
  })
}

/* -------------------------------------------------------------------------- */
/* Top bar, banner, sidebar                                                    */
/* -------------------------------------------------------------------------- */

function syncChipText(status) {
  if (!status.configured) return '未配置同步'
  switch (status.state) {
    case 'syncing':
      return '同步中…'
    case 'synced':
      return status.pendingCount > 0 ? `已同步 · 待同步 ${status.pendingCount}` : '已同步'
    case 'offline':
      return status.pendingCount > 0 ? `离线 · 待同步 ${status.pendingCount}` : '离线'
    case 'needs_strategy':
      return '待选择接入策略'
    case 'auth_error':
      return '需重新配置 Token'
    case 'permission_missing':
      return '缺少主机权限'
    case 'blocked':
      return '同步受阻'
    case 'error':
      return '同步异常'
    case 'idle':
      return '同步待命'
    default:
      return '未配置同步'
  }
}

function renderTopbar() {
  const status = snapshot.status
  const projectName = effectiveProjectName(activeState().settings)
  elements.brandName.textContent = projectName
  elements.brandName.title = projectName
  document.title = projectName
  elements.syncChip.dataset.state = status.configured ? status.state : 'unconfigured'
  elements.syncLabel.textContent = syncChipText(status)
  elements.syncChip.title = '打开 DataRoost 同步设置'
}

function bannerContent() {
  const status = snapshot.status
  const conflicts = activeState().conflicts.length
  const open = { action: '打开设置' }
  if (!status.configured) return null
  if (status.state === 'auth_error') {
    return {
      kind: 'danger',
      text: 'DataRoost Token 无效、已过期、被吊销或已轮换。本地功能不受影响；请在设置中重新填写 Token。',
      ...open,
    }
  }
  if (status.state === 'needs_strategy') {
    return {
      kind: 'warn',
      text: '本地与服务器都已有数据，需要先在设置中选择首次接入方式（合并或以服务器为准）。本地功能仍可使用。',
      ...open,
    }
  }
  if (status.state === 'permission_missing') {
    return {
      kind: 'danger',
      text: '缺少访问 DataRoost 服务地址的主机权限，同步已暂停；本地功能不受影响。请在设置中重新保存并允许权限。',
      ...open,
    }
  }
  if (status.state === 'blocked') {
    return {
      kind: 'danger',
      text: status.lastError?.message || '同步被服务端配置阻断，请在设置中查看详情。',
      ...open,
    }
  }
  if (status.state === 'error') {
    return {
      kind: 'danger',
      text: `同步异常：${status.lastError?.message || '未知错误'}`,
      ...open,
    }
  }
  if (conflicts > 0) {
    return {
      kind: 'warn',
      text: `有 ${conflicts} 个同步冲突副本待处理，请选择导入或删除。`,
      ...open,
    }
  }
  if (status.state === 'offline') {
    return {
      kind: 'warn',
      text: `无法连接 DataRoost，本地修改会在恢复连接后自动同步${status.pendingCount > 0 ? `（当前待同步 ${status.pendingCount} 条）` : ''}。`,
      ...open,
    }
  }
  if (status.state === 'synced' && (status.failedCount > 0 || status.lastError)) {
    return {
      kind: 'warn',
      text: `部分记录同步失败：${status.lastError?.message || `失败 ${status.failedCount} 条`}`,
      ...open,
    }
  }
  return null
}

function renderBanner() {
  const content = bannerContent()
  if (!content) {
    elements.banner.hidden = true
    return
  }
  elements.banner.hidden = false
  elements.banner.dataset.kind = content.kind
  elements.bannerText.textContent = content.text
  elements.bannerAction.hidden = false
  elements.bannerAction.textContent = content.action
}

function listTaskCount(listId) {
  return activeState().tasks.filter((task) => task.listId === listId && !task.archived).length
}

function captureListFocusId() {
  const active = document.activeElement
  if (!active || !elements.listTree.contains(active) || !active.classList.contains('drag-handle')) {
    return null
  }
  return active.closest('.list-item')?.dataset.listId || null
}

function captureTaskFocus() {
  const active = document.activeElement
  if (!active || !elements.taskList.contains(active)) return { dragId: null, progressId: null }
  if (active.classList.contains('task-progress-slider')) {
    return { dragId: null, progressId: active.dataset.progressFor || null }
  }
  if (active.classList.contains('drag-handle')) {
    return { dragId: active.closest('.task-card')?.dataset.taskId || null, progressId: null }
  }
  return { dragId: null, progressId: null }
}

function renderSidebar() {
  // Remember keyboard focus across re-renders (drag handle for list ordering).
  const autoFocusListId = captureListFocusId()
  ensureSelectedList()
  clear(elements.listTree)
  const lists = activeLists(activeState())
  for (const list of lists) {
    const isActive = list.id === selectedListId
    const item = h(
      'li',
      {
        class: `list-item${isActive ? ' is-active' : ''}`,
        dataset: { listId: list.id },
        on: {
          dragover: (event) => onListDragOver(event, list.id),
          drop: (event) => onListDrop(event, list.id),
          dragleave: (event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              event.currentTarget.classList.remove('drop-before', 'drop-after')
            }
          },
        },
      },
      h('button', {
        class: 'drag-handle',
        type: 'button',
        draggable: true,
        text: '⋮⋮',
        title: '拖动调整列表顺序；聚焦后按 Alt + ↑/↓ 移动',
        'aria-label': `调整列表「${list.name}」的顺序`,
        on: {
          dragstart: (event) => onListDragStart(event, list.id),
          dragend: onListDragEnd,
          keydown: (event) => onListHandleKeydown(event, list.id),
        },
      }),
      h(
        'button',
        {
          class: 'list-select',
          type: 'button',
          title: list.name,
          'aria-current': isActive ? 'true' : undefined,
          on: {
            click: () => {
              selectedListId = list.id
              if (currentView !== 'tasks') switchView('tasks')
              else renderAll()
            },
          },
        },
        h('span', { class: 'list-name', text: list.name }),
        h('span', { class: 'list-count', text: String(listTaskCount(list.id)), title: '未归档任务数' }),
      ),
      h(
        'div',
        { class: 'list-item-actions' },
        h('button', {
          class: 'mini-btn',
          type: 'button',
          text: '✎',
          title: '重命名列表',
          'aria-label': `重命名列表「${list.name}」`,
          on: { click: () => openListDialog({ type: 'rename', listId: list.id }) },
        }),
        h('button', {
          class: 'mini-btn',
          type: 'button',
          text: '✕',
          title: '删除列表（任务会自动归档）',
          'aria-label': `删除列表「${list.name}」`,
          on: { click: () => requestDeleteList(list) },
        }),
      ),
    )
    elements.listTree.appendChild(item)
  }
  const focusId = pendingFocusListHandle || autoFocusListId
  pendingFocusListHandle = null
  if (focusId) {
    elements.listTree
      .querySelector(`.list-item[data-list-id="${CSS.escape(focusId)}"] .drag-handle`)
      ?.focus()
  }
}

/* -------------------------------------------------------------------------- */
/* Tasks view and filters                                                      */
/* -------------------------------------------------------------------------- */

function setFilters(patch) {
  filters = { ...filters, ...patch }
  if ('tags' in patch) filters.tags = [...patch.tags]
  renderTasks()
}

function clearAllFilters() {
  filters = { ...DEFAULT_FILTERS, tags: [] }
  elements.taskSearch.value = ''
  renderTasks()
}

function filterChips() {
  const chips = []
  const add = (key, label, value) => {
    chips.push(
      h(
        'span',
        { class: 'chip' },
        label,
        h('button', {
          type: 'button',
          text: '✕',
          'aria-label': `移除筛选：${label}`,
          on: { click: () => updateFilterFromChip(key, value) },
        }),
      ),
    )
  }
  if (filters.priority !== 'all') add('priority', `优先级：${PRIORITY_LABELS[filters.priority]}`, 'all')
  if (filters.completion !== 'all') {
    add('completion', filters.completion === 'completed' ? '已完成' : '未完成', 'all')
  }
  if (filters.archive !== 'active') {
    add('archive', filters.archive === 'archived' ? '已归档' : '归档：全部', 'active')
  }
  if (filters.suspension !== 'all') {
    add('suspension', filters.suspension === 'suspended' ? '已挂起' : '未挂起', 'all')
  }
  for (const tag of filters.tags) add('tags', `#${tag}`, tag)
  return chips
}

function updateFilterFromChip(key, value) {
  if (key === 'tags') setFilters({ tags: filters.tags.filter((tag) => tag !== value) })
  else setFilters({ [key]: value })
}

function renderFilterTags() {
  clear(elements.filterTags)
  const available = allTags(activeState().tasks)
  const selected = normalizeTags(filters.tags)
  const merged = [...available]
  for (const tag of selected) {
    if (!merged.some((item) => item.toLowerCase() === tag.toLowerCase())) merged.push(tag)
  }
  if (merged.length === 0) {
    elements.filterTags.appendChild(h('span', { class: 'tag-empty', text: '当前还没有标签；可在编辑任务时添加。' }))
    return
  }
  for (const tag of merged) {
    const checked = selected.some((item) => item.toLowerCase() === tag.toLowerCase())
    const key = tag.toLowerCase()
    const input = h('input', {
      type: 'checkbox',
      checked,
      dataset: { tagKey: key },
      on: {
        change: () => {
          const nextTags = checked
            ? selected.filter((item) => item.toLowerCase() !== key)
            : [...selected, tag]
          pendingFocusTagKey = key
          setFilters({ tags: nextTags })
        },
      },
    })
    elements.filterTags.appendChild(
      h('label', { class: 'tag-option', dataset: { tagKey: key } }, input, h('span', { text: `#${tag}` })),
    )
    if (pendingFocusTagKey === key) {
      pendingFocusTagKey = null
      requestAnimationFrame(() => input.focus())
    }
  }
}

function renderFilterControls() {
  const active = countActiveFilters(filters)
  elements.filterBadge.hidden = active === 0
  elements.filterBadge.textContent = String(active)
  elements.filterClearBtn.hidden = isDefaultFilters(filters)
  elements.filterPriority.value = filters.priority
  elements.filterCompletion.value = filters.completion
  elements.filterArchive.value = filters.archive
  elements.filterSuspension.value = filters.suspension
  elements.filterToggle.setAttribute('aria-expanded', elements.filterPanel.hidden ? 'false' : 'true')
  if (document.activeElement !== elements.taskSearch && elements.taskSearch.value !== filters.query) {
    elements.taskSearch.value = filters.query
  }
}

function renderActiveFilterChips() {
  clear(elements.activeFilters)
  const chips = filterChips()
  if (chips.length === 0) {
    elements.activeFilters.hidden = true
    return
  }
  elements.activeFilters.hidden = false
  append(elements.activeFilters, ...chips)
  elements.activeFilters.appendChild(
    h('button', {
      class: 'chip-clear',
      type: 'button',
      text: '清除全部筛选',
      on: { click: clearAllFilters },
    }),
  )
}

function emptyBlock(title, description, actionLabel, onAction) {
  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'empty-title', text: title }),
    h('p', { text: description }),
    actionLabel
      ? h('button', { class: 'btn btn-outline', type: 'button', text: actionLabel, on: { click: onAction } })
      : null,
  )
}

function taskCohort(task) {
  return `${task.completed ? '1' : '0'}:${task.suspended ? '1' : '0'}`
}

function taskMeta(task, { archivedView = false } = {}) {
  const meta = []
  meta.push(
    h('span', {
      class: `pill pill-${task.priority}`,
      text: `优先级 ${PRIORITY_LABELS[task.priority] || task.priority}`,
    }),
  )
  const overdue = !task.completed && !task.archived && task.dueDate < todayKey()
  meta.push(
    h('span', {
      class: `due-date${overdue ? ' is-overdue' : ''}`,
      text: `${overdue ? '已逾期 · ' : '截止 '}${task.dueDate}`,
      title: overdue ? '已超过截止日期' : '截止日期',
    }),
  )
  for (const tag of task.tags || []) {
    meta.push(h('span', { class: 'tag-chip', text: `#${tag}` }))
  }
  if (task.suspended) meta.push(h('span', { class: 'pill pill-suspended', text: '已挂起' }))
  if (task.archived) meta.push(h('span', { class: 'pill pill-archived', text: '已归档' }))
  if (archivedView && task.archivedAt) {
    meta.push(h('span', { text: `归档于 ${formatDateTime(task.archivedAt)}` }))
  }
  return h('div', { class: 'task-meta' }, ...meta)
}

const PROGRESS_STEP = 5

function clampProgressValue(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(100, Math.round(number)))
}

function sliderProgressValue(value) {
  return Math.round(clampProgressValue(value) / PROGRESS_STEP) * PROGRESS_STEP
}

function updateInlineProgressVisual(slider, valueEl, value) {
  const progress = clampProgressValue(value)
  const band = progressBand(progress)
  slider.dataset.band = band
  slider.style.setProperty('--progress', `${progress}%`)
  slider.setAttribute('aria-valuetext', `${progress}%（${PROGRESS_BAND_LABELS[band]}）`)
  valueEl.textContent = `${progress}%`
  valueEl.dataset.band = band
}

function progressBar(task, { editable = false, clickableValue = false } = {}) {
  const progress = clampProgressValue(task.progress)
  const sliderProgress = sliderProgressValue(progress)
  const band = progressBand(progress)
  const valueProps = {
    class: 'progress-value',
    dataset: { band, progressValueFor: task.id },
    text: `${progress}%`,
  }
  if (clickableValue) {
    valueProps.type = 'button'
    valueProps.title = '精确编辑进度'
    valueProps['aria-label'] = `打开编辑对话框修改「${task.title}」的进度，当前 ${progress}%`
    valueProps.on = { click: () => openTaskDialog(task.id) }
  }
  const valueEl = h(clickableValue ? 'button' : 'span', valueProps)

  if (!editable) {
    return h(
      'div',
      { class: 'progress-line' },
      h(
        'div',
        {
          class: 'progress-track',
          role: 'progressbar',
          'aria-valuemin': '0',
          'aria-valuemax': '100',
          'aria-valuenow': String(progress),
          'aria-valuetext': `${progress}%（${PROGRESS_BAND_LABELS[band]}）`,
          'aria-label': `任务「${task.title}」的进度`,
        },
        h('div', { class: 'progress-fill', dataset: { band }, style: `width: ${progress}%` }),
      ),
      valueEl,
    )
  }

  const slider = h('input', {
    class: 'task-progress-slider',
    type: 'range',
    min: '0',
    max: '100',
    step: String(PROGRESS_STEP),
    value: String(sliderProgress),
    dataset: { band: progressBand(sliderProgress), progressFor: task.id },
    title: '左右拖动调整进度（5% 步进，100% 自动完成）',
    'aria-label': `任务「${task.title}」的进度`,
    'aria-valuetext': `${sliderProgress}%（${PROGRESS_BAND_LABELS[progressBand(sliderProgress)]}）`,
  })
  slider.style.setProperty('--progress', `${sliderProgress}%`)
  slider.addEventListener('input', () => {
    updateInlineProgressVisual(slider, valueEl, slider.value)
  })
  slider.addEventListener('change', async () => {
    const next = clampProgressValue(slider.value)
    updateInlineProgressVisual(slider, valueEl, next)
    const keepFocus = document.activeElement === slider
    if (keepFocus) pendingFocusProgressTaskId = task.id
    const response = await commandWithToast('task:set-progress', { taskId: task.id, progress: next })
    if (!response) renderTasks()
  })
  return h('div', { class: 'progress-line' }, slider, valueEl)
}

function taskCard(task, visibleTasks) {
  const archived = Boolean(task.archived)
  const card = h('div', {
    class: [
      'task-card',
      task.completed ? 'is-completed' : '',
      task.suspended ? 'is-suspended' : '',
      archived ? 'is-archived' : '',
    ]
      .filter(Boolean)
      .join(' '),
    role: 'listitem',
    dataset: { taskId: task.id, cohort: taskCohort(task) },
    on: {
      dragover: (event) => onTaskDragOver(event, task, card),
      drop: (event) => onTaskDrop(event, task),
      dragleave: (event) => {
        if (!card.contains(event.relatedTarget)) card.classList.remove('drop-before', 'drop-after')
      },
    },
  })

  if (!archived) {
    card.appendChild(
      h('button', {
        class: 'drag-handle',
        type: 'button',
        draggable: true,
        text: '⋮⋮',
        title: '拖动排序（仅同完成/挂起分组）；聚焦后按 Alt + ↑/↓ 移动',
        'aria-label': `调整任务「${task.title}」的顺序`,
        on: {
          dragstart: (event) => onTaskDragStart(event, task),
          dragend: onTaskDragEnd,
          keydown: (event) => onTaskHandleKeydown(event, task, visibleTasks),
        },
      }),
    )
  }

  const checkboxId = `task-check-${task.id}`
  const checkbox = h('input', {
    id: checkboxId,
    class: 'task-check',
    type: 'checkbox',
    checked: Boolean(task.completed),
    disabled: archived,
    'aria-label': archived
      ? `已归档任务「${task.title}」不可切换完成状态`
      : task.completed
        ? `将「${task.title}」标记为未完成`
        : `将「${task.title}」标记为已完成`,
    on: {
      change: async (event) => {
        const completed = event.currentTarget.checked
        await commandWithToast('task:set-completed', { taskId: task.id, completed })
      },
    },
  })

  const titleNode = archived
    ? h('span', { class: 'task-title', text: task.title })
    : h('button', {
        class: 'task-title',
        type: 'button',
        text: task.title,
        title: '编辑任务',
        on: { click: () => openTaskDialog(task.id) },
      })

  const body = h(
    'div',
    { class: 'task-body' },
    h('div', { class: 'task-title-row' }, titleNode),
    taskMeta(task),
    progressBar(task, { editable: !archived, clickableValue: !archived }),
  )

  const actions = []
  if (archived) {
    actions.push(
      h('button', {
        class: 'text-btn',
        type: 'button',
        text: '还原',
        on: { click: () => restoreTask(task.id, null) },
      }),
    )
  } else {
    actions.push(
      h('button', {
        class: 'text-btn',
        type: 'button',
        text: '编辑',
        on: { click: () => openTaskDialog(task.id) },
      }),
      h('button', {
        class: 'text-btn',
        type: 'button',
        text: task.suspended ? '取消挂起' : '挂起',
        on: {
          click: () =>
            commandWithToast(
              'task:set-suspended',
              { taskId: task.id, suspended: !task.suspended },
              task.suspended ? '已取消挂起' : '已挂起，周报将不再包含该任务',
            ),
        },
      }),
      h('button', {
        class: 'text-btn',
        type: 'button',
        text: '归档',
        on: { click: () => archiveOneTask(task.id) },
      }),
    )
  }
  append(card, ...(archived ? [h('span', { style: 'width: 4px' })] : []), checkbox, body, h('div', { class: 'task-actions' }, ...actions))
  return card
}

function renderTasks() {
  // A re-render (response + broadcast snapshot) must not drop keyboard focus
  // from an inline progress slider or a drag handle.
  const autoFocus = captureTaskFocus()
  const app = activeState()
  const list = ensureSelectedList()
  const lists = activeLists(app)
  renderFilterControls()
  renderActiveFilterChips()
  renderFilterTags()
  clear(elements.taskList)
  clear(elements.taskEmpty)

  if (!list) {
    pendingFocusTaskHandle = null
    pendingFocusProgressTaskId = null
    elements.taskSummary.textContent = lists.length === 0 ? '还没有任务列表' : ''
    elements.tabTaskCount.textContent = '0'
    elements.taskEmpty.hidden = false
    elements.taskEmpty.appendChild(
      emptyBlock('还没有任务列表', '先创建一个列表，或直接在上方输入标题，会自动建立「收件箱」。', '新建列表', () =>
        openListDialog({ type: 'create' }),
      ),
    )
    return
  }

  const listTasks = sortedListTasks(app, list.id)
  const visibleTasks = listTasks.filter((task) => matchesFilters(task, normalizeCurrentFilters()))
  elements.tabTaskCount.textContent = String(visibleTasks.length)
  const nonArchivedCount = listTasks.filter((task) => !task.archived).length
  elements.taskSummary.textContent = `${list.name} · 显示 ${visibleTasks.length} 项 / 共 ${listTasks.length} 项（未归档 ${nonArchivedCount} 项）`

  if (visibleTasks.length === 0) {
    pendingFocusTaskHandle = null
    pendingFocusProgressTaskId = null
    elements.taskEmpty.hidden = false
    if (!isDefaultFilters(filters)) {
      elements.taskEmpty.appendChild(
        emptyBlock('没有匹配当前筛选的任务', '调整搜索或筛选条件后再试。', '清除全部筛选', clearAllFilters),
      )
    } else {
      elements.taskEmpty.appendChild(
        emptyBlock('这个列表还没有任务', '在上方输入标题并按回车即可创建；新任务默认排在最前面。'),
      )
    }
    return
  }

  elements.taskEmpty.hidden = true
  for (const task of visibleTasks) elements.taskList.appendChild(taskCard(task, visibleTasks))

  const dragFocusId = pendingFocusTaskHandle || autoFocus.dragId
  pendingFocusTaskHandle = null
  if (dragFocusId) {
    elements.taskList
      .querySelector(`.task-card[data-task-id="${CSS.escape(dragFocusId)}"] .drag-handle`)
      ?.focus()
  }
  const progressFocusId = pendingFocusProgressTaskId || autoFocus.progressId
  pendingFocusProgressTaskId = null
  if (progressFocusId) {
    elements.taskList
      .querySelector(`.task-progress-slider[data-progress-for="${CSS.escape(progressFocusId)}"]`)
      ?.focus()
  }
}

/* -------------------------------------------------------------------------- */
/* Task drag and drop                                                          */
/* -------------------------------------------------------------------------- */

function onTaskDragStart(event, task) {
  dragTask = { id: task.id, cohort: taskCohort(task), listId: task.listId }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', task.id)
  event.currentTarget.closest('.task-card')?.classList.add('is-dragging')
}

function onTaskDragEnd() {
  dragTask = null
  document.querySelectorAll('.task-card.is-dragging').forEach((node) => node.classList.remove('is-dragging'))
  clearDropMarkers()
}

function onTaskDragOver(event, targetTask, card) {
  if (!dragTask || dragTask.id === targetTask.id) return
  if (
    dragTask.listId !== targetTask.listId ||
    dragTask.cohort !== taskCohort(targetTask) ||
    targetTask.archived
  ) {
    return
  }
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const rect = card.getBoundingClientRect()
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  document.querySelectorAll('.task-card.drop-before, .task-card.drop-after').forEach((node) => {
    if (node !== card) node.classList.remove('drop-before', 'drop-after')
  })
  card.classList.toggle('drop-before', position === 'before')
  card.classList.toggle('drop-after', position === 'after')
}

async function onTaskDrop(event, targetTask) {
  if (!dragTask) return
  event.preventDefault()
  const card = event.currentTarget
  const position = card.classList.contains('drop-after') ? 'after' : 'before'
  const moved = dragTask
  const canDrop =
    moved.id !== targetTask.id &&
    moved.listId === targetTask.listId &&
    moved.cohort === taskCohort(targetTask) &&
    !targetTask.archived
  clearDropMarkers()
  dragTask = null
  document.querySelectorAll('.task-card.is-dragging').forEach((node) => node.classList.remove('is-dragging'))
  if (!canDrop) return
  pendingFocusTaskHandle = moved.id
  await commandWithToast('task:reorder', { taskId: moved.id, targetId: targetTask.id, position })
}

async function onTaskHandleKeydown(event, task, visibleTasks) {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
  event.preventDefault()
  if (task.archived) return
  const cohort = taskCohort(task)
  const sameCohort = visibleTasks.filter((item) => !item.archived && item.listId === task.listId && taskCohort(item) === cohort)
  const index = sameCohort.findIndex((item) => item.id === task.id)
  const neighbor = event.key === 'ArrowUp' ? sameCohort[index - 1] : sameCohort[index + 1]
  if (!neighbor) {
    toast(event.key === 'ArrowUp' ? '已经在当前分组顶部' : '已经在当前分组底部')
    return
  }
  pendingFocusTaskHandle = task.id
  await commandWithToast('task:reorder', {
    taskId: task.id,
    targetId: neighbor.id,
    position: event.key === 'ArrowUp' ? 'before' : 'after',
  })
}

/* -------------------------------------------------------------------------- */
/* List drag, create, rename, delete                                           */
/* -------------------------------------------------------------------------- */

function onListDragStart(event, listId) {
  dragListId = listId
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', listId)
  event.currentTarget.closest('.list-item')?.classList.add('is-dragging')
}

function onListDragEnd() {
  dragListId = null
  document.querySelectorAll('.list-item.is-dragging').forEach((node) => node.classList.remove('is-dragging'))
  clearDropMarkers()
}

function onListDragOver(event, targetId) {
  if (!dragListId || dragListId === targetId) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const item = event.currentTarget
  const rect = item.getBoundingClientRect()
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  document.querySelectorAll('.list-item.drop-before, .list-item.drop-after').forEach((node) => {
    if (node !== item) node.classList.remove('drop-before', 'drop-after')
  })
  item.classList.toggle('drop-before', position === 'before')
  item.classList.toggle('drop-after', position === 'after')
}

async function onListDrop(event, targetId) {
  if (!dragListId) return
  event.preventDefault()
  const item = event.currentTarget
  const position = item.classList.contains('drop-after') ? 'after' : 'before'
  const moved = dragListId
  dragListId = null
  clearDropMarkers()
  document.querySelectorAll('.list-item.is-dragging').forEach((node) => node.classList.remove('is-dragging'))
  if (moved === targetId) return
  await reorderListRelative(moved, targetId, position)
}

function reorderedListIds(movedId, targetId, position) {
  const ids = activeLists(activeState()).map((list) => list.id)
  const from = ids.indexOf(movedId)
  if (from < 0) return null
  ids.splice(from, 1)
  const targetIndex = ids.indexOf(targetId)
  if (targetIndex < 0) return null
  ids.splice(position === 'after' ? targetIndex + 1 : targetIndex, 0, movedId)
  return ids
}

async function reorderListRelative(movedId, targetId, position) {
  const listIds = reorderedListIds(movedId, targetId, position)
  if (!listIds) return
  pendingFocusListHandle = movedId
  await commandWithToast('list:reorder', { listIds })
}

async function onListHandleKeydown(event, listId) {
  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
  event.preventDefault()
  const ids = activeLists(activeState()).map((list) => list.id)
  const index = ids.indexOf(listId)
  const neighborId = event.key === 'ArrowUp' ? ids[index - 1] : ids[index + 1]
  if (!neighborId) {
    toast(event.key === 'ArrowUp' ? '已经在列表顶部' : '已经在列表底部')
    return
  }
  await reorderListRelative(listId, neighborId, event.key === 'ArrowUp' ? 'before' : 'after')
}

function openListDialog(mode) {
  listDialogMode = mode
  elements.listFormError.hidden = true
  if (mode.type === 'rename') {
    const list = activeState().lists.find((item) => item.id === mode.listId && !item.deletedAt)
    if (!list) return
    elements.listDialogTitle.textContent = '重命名列表'
    elements.listName.value = list.name
  } else {
    elements.listDialogTitle.textContent = '新建列表'
    elements.listName.value = ''
  }
  elements.listDialog.showModal()
  elements.listName.focus()
  elements.listName.select()
}

async function submitListForm(event) {
  event.preventDefault()
  const name = elements.listName.value.trim()
  if (!name) {
    elements.listFormError.textContent = '请输入列表名称'
    elements.listFormError.hidden = false
    elements.listName.focus()
    return
  }
  try {
    if (listDialogMode.type === 'rename') {
      await runCommand('list:rename', { listId: listDialogMode.listId, name })
      toast('列表已重命名', 'success')
    } else {
      const response = await runCommand('list:create', { name })
      selectedListId = response.result.listId
      applySnapshot(response.snapshot)
      toast('列表已创建', 'success')
    }
    elements.listDialog.close()
  } catch (error) {
    elements.listFormError.textContent = error.message
    elements.listFormError.hidden = false
  }
}

async function requestDeleteList(list) {
  const activeCount = activeState().tasks.filter((task) => task.listId === list.id && !task.archived).length
  const confirmed = await askConfirm({
    title: `删除列表「${list.name}」？`,
    message:
      activeCount > 0
        ? `该列表下的 ${activeCount} 个未归档任务会自动归档，不会永久删除；归档后可在“已归档”中查看或还原。`
        : '该列表下没有未归档任务。删除后列表名称会保留用于归档记录。',
    confirmLabel: '删除列表',
  })
  if (!confirmed) return
  const response = await commandWithToast('list:delete', { listId: list.id })
  if (response) {
    const archived = response.result?.archivedTaskIds?.length || 0
    toast(archived > 0 ? `列表已删除，${archived} 个任务已归档` : '列表已删除', 'success')
  }
}

/* -------------------------------------------------------------------------- */
/* Task actions and dialogs                                                    */
/* -------------------------------------------------------------------------- */

async function archiveOneTask(taskId) {
  await commandWithToast('task:archive', { taskId }, '任务已归档，可在“已归档”中还原或永久删除')
}

async function restoreTask(taskId, targetListId) {
  const payload = { taskId }
  if (targetListId) payload.targetListId = targetListId
  archiveSelection.delete(taskId)
  await commandWithToast('task:restore', payload, '任务已还原')
}

function updateTaskProgressUi(value) {
  const progress = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
  elements.taskProgressRange.value = String(progress)
  elements.taskProgressNumber.value = String(progress)
  elements.taskProgressLabel.textContent = progress === 100 ? `${progress}% · 已完成` : `${progress}% · 未完成`
}

function openTaskDialog(taskId) {
  const task = activeState().tasks.find((item) => item.id === taskId)
  if (!task) {
    toast('任务不存在，可能已被删除', 'error')
    return
  }
  editingTaskId = taskId
  elements.taskFormError.hidden = true
  elements.taskSaveBtn.disabled = false
  clear(elements.taskListSelect)
  const lists = activeLists(activeState())
  for (const list of lists) {
    elements.taskListSelect.appendChild(h('option', { value: list.id, text: list.name }))
  }
  if (!lists.some((list) => list.id === task.listId)) {
    const fallback = activeState().lists.find((list) => list.id === task.listId)
    elements.taskListSelect.appendChild(
      h('option', { value: task.listId, text: `${fallback?.name || '未知列表'}（已删除）` }),
    )
  }
  elements.taskListSelect.value = task.listId
  elements.taskTitle.value = task.title
  elements.taskPriority.value = task.priority
  elements.taskDueDate.value = task.dueDate
  elements.taskTags.value = (task.tags || []).join(', ')
  elements.taskNotes.value = task.notes || ''
  updateTaskProgressUi(task.progress)
  elements.taskDialog.showModal()
  elements.taskTitle.focus()
  elements.taskTitle.select()
}

async function submitTaskForm(event) {
  event.preventDefault()
  if (!editingTaskId) return
  const title = elements.taskTitle.value.trim()
  const dueDate = elements.taskDueDate.value
  const progress = Number(elements.taskProgressNumber.value)
  if (!title) {
    elements.taskFormError.textContent = '任务标题不能为空'
    elements.taskFormError.hidden = false
    elements.taskTitle.focus()
    return
  }
  if (!dueDate) {
    elements.taskFormError.textContent = '请选择截止日期'
    elements.taskFormError.hidden = false
    elements.taskDueDate.focus()
    return
  }
  if (!Number.isInteger(progress) || progress < 0 || progress > 100) {
    elements.taskFormError.textContent = '进度必须是 0–100 的整数'
    elements.taskFormError.hidden = false
    elements.taskProgressNumber.focus()
    return
  }
  const patch = {
    title,
    listId: elements.taskListSelect.value,
    priority: elements.taskPriority.value,
    dueDate,
    tags: normalizeTags(elements.taskTags.value),
    notes: elements.taskNotes.value,
    progress,
  }
  elements.taskSaveBtn.disabled = true
  try {
    await runCommand('task:update', { taskId: editingTaskId, patch })
    elements.taskDialog.close()
    toast('任务已保存', 'success')
  } catch (error) {
    elements.taskFormError.textContent = error.message
    elements.taskFormError.hidden = false
  } finally {
    elements.taskSaveBtn.disabled = false
  }
}

async function submitQuickAdd(event) {
  event.preventDefault()
  const title = elements.quickAddInput.value.trim()
  if (!title) {
    toast('请输入任务标题', 'error')
    elements.quickAddInput.focus()
    return
  }
  if (title.length > LIMITS.title) {
    toast(`任务标题不能超过 ${LIMITS.title} 个字符`, 'error')
    return
  }
  const payload = { title }
  const list = ensureSelectedList()
  if (list) payload.listId = list.id
  try {
    const response = await runCommand('task:create', payload)
    selectedListId = response.result.listId
    elements.quickAddInput.value = ''
    if (response.snapshot) applySnapshot(response.snapshot)
    elements.quickAddInput.focus()
    const created = response.snapshot?.app.tasks.find((task) => task.id === response.result.taskId)
    if (created && !matchesFilters(created, normalizeCurrentFilters())) {
      toast('任务已创建，但被当前筛选条件隐藏', 'info', 3200)
    }
  } catch (error) {
    toast(error.message, 'error')
  }
}

/* -------------------------------------------------------------------------- */
/* Archive view                                                                */
/* -------------------------------------------------------------------------- */

function visibleArchiveTasks() {
  const query = archiveQuery.trim().toLowerCase()
  return activeState()
    .tasks.filter((task) => {
      if (!task.archived) return false
      if (archiveListFilter !== 'all' && task.listId !== archiveListFilter) return false
      if (query) {
        const haystack = `${task.title || ''}\n${task.notes || ''}`.toLowerCase()
        if (!haystack.includes(query)) return false
      }
      return true
    })
    .slice()
    .sort(compareTasks)
}

function renderArchive() {
  const app = activeState()
  const allArchived = app.tasks.filter((task) => task.archived)
  elements.tabArchiveCount.textContent = String(allArchived.length)

  const archivedListIds = new Set(allArchived.map((task) => task.listId))
  if (archiveListFilter !== 'all' && !app.lists.some((list) => list.id === archiveListFilter)) {
    archiveListFilter = 'all'
  }
  archivedListIds.add(archiveListFilter)
  clear(elements.archiveListFilter)
  elements.archiveListFilter.appendChild(h('option', { value: 'all', text: '全部列表' }))
  const filterLists = app.lists
    .filter((list) => archivedListIds.has(list.id))
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  for (const list of filterLists) {
    elements.archiveListFilter.appendChild(h('option', { value: list.id, text: list.name }))
  }
  elements.archiveListFilter.value = archiveListFilter

  const lists = activeLists(app)
  if (archiveRestoreTarget && !lists.some((list) => list.id === archiveRestoreTarget)) {
    archiveRestoreTarget = ''
  }
  clear(elements.archiveRestoreTarget)
  elements.archiveRestoreTarget.appendChild(h('option', { value: '', text: '原列表（不可用时回默认）' }))
  for (const list of lists) {
    elements.archiveRestoreTarget.appendChild(h('option', { value: list.id, text: list.name }))
  }
  elements.archiveRestoreTarget.value = archiveRestoreTarget

  const visible = visibleArchiveTasks()
  const visibleIds = new Set(visible.map((task) => task.id))
  archiveSelection = new Set([...archiveSelection].filter((id) => visibleIds.has(id)))

  elements.archiveCount.textContent =
    allArchived.length === 0
      ? '还没有已归档任务'
      : `共 ${allArchived.length} 条归档任务，当前显示 ${visible.length} 条`
  elements.archiveExportBtn.disabled = visible.length === 0
  elements.archiveExportBtn.title = visible.length === 0 ? '当前没有可导出的归档任务' : '导出当前筛选结果'
  clear(elements.archiveList)
  clear(elements.archiveEmpty)

  const allSelected = visible.length > 0 && visible.every((task) => archiveSelection.has(task.id))
  elements.archiveSelectAll.checked = allSelected
  elements.archiveSelectAll.indeterminate = !allSelected && visible.some((task) => archiveSelection.has(task.id))
  elements.archiveSelectAll.disabled = visible.length === 0
  elements.archiveBulkRestore.disabled = archiveSelection.size === 0
  elements.archiveBulkDelete.disabled = archiveSelection.size === 0

  if (visible.length === 0) {
    elements.archiveEmpty.hidden = false
    if (allArchived.length === 0) {
      elements.archiveEmpty.appendChild(
        emptyBlock('还没有归档任务', '在任务卡片上点击「归档」，任务会从当前列表移出并出现在这里。'),
      )
    } else {
      elements.archiveEmpty.appendChild(
        emptyBlock('没有匹配的归档任务', '换一个关键词或列表筛选试试。', '清除归档筛选', () => {
          archiveQuery = ''
          archiveListFilter = 'all'
          elements.archiveSearch.value = ''
          archiveSelection.clear()
          renderArchive()
        }),
      )
    }
    return
  }
  elements.archiveEmpty.hidden = true

  for (const task of visible) {
    const selected = archiveSelection.has(task.id)
    const row = h(
      'div',
      { class: 'archive-row', dataset: { taskId: task.id } },
      h('input', {
        type: 'checkbox',
        checked: selected,
        'aria-label': `选择归档任务「${task.title}」`,
        on: {
          change: (event) => {
            if (event.currentTarget.checked) archiveSelection.add(task.id)
            else archiveSelection.delete(task.id)
            renderArchive()
          },
        },
      }),
      h(
        'div',
        { class: 'archive-body' },
        h('div', { class: 'archive-title', text: task.title }),
        taskMeta(task, { archivedView: true }),
        progressBar(task, { editable: false, clickableValue: false }),
      ),
      h(
        'div',
        { class: 'archive-actions' },
        h('button', {
          class: 'text-btn',
          type: 'button',
          text: '还原',
          on: { click: () => restoreTask(task.id, archiveRestoreTarget || null) },
        }),
        h('button', {
          class: 'text-btn danger',
          type: 'button',
          text: '永久删除',
          on: { click: () => requestDeleteArchived([task.id]) },
        }),
      ),
    )
    elements.archiveList.appendChild(row)
  }
}

function selectedArchiveIds() {
  const visible = new Set(visibleArchiveTasks().map((task) => task.id))
  return [...archiveSelection].filter((id) => visible.has(id))
}

async function requestDeleteArchived(taskIds) {
  if (taskIds.length === 0) return
  const confirmed = await askConfirm({
    title: taskIds.length === 1 ? '永久删除这个任务？' : `永久删除 ${taskIds.length} 个已归档任务？`,
    message: '永久删除后无法恢复，也不会再参与同步。此操作不可撤销。',
    confirmLabel: '永久删除',
  })
  if (!confirmed) return
  const response = await commandWithToast('task:delete-archived', { taskIds })
  if (response) {
    for (const id of taskIds) archiveSelection.delete(id)
    if (response.snapshot) applySnapshot(response.snapshot)
    toast(taskIds.length === 1 ? '任务已永久删除' : `已永久删除 ${taskIds.length} 个任务`, 'success')
  }
}

function exportArchiveCsv() {
  const visible = visibleArchiveTasks()
  if (visible.length === 0) {
    toast('当前没有可导出的归档任务', 'error')
    return
  }
  const csv = archiveToCsv(activeState(), { query: archiveQuery, listId: archiveListFilter })
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `ext-work-todo-archived-${localDateKey(new Date())}.csv`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast(`已导出 ${visible.length} 条归档任务`, 'success')
}

/* -------------------------------------------------------------------------- */
/* Weekly report                                                               */
/* -------------------------------------------------------------------------- */

function remoteReportDraft() {
  const value = activeState().settings?.reportDraft
  return typeof value === 'string' ? value : null
}

function setReportStatus(text) {
  elements.reportStatus.textContent = text
}

function generatedReport() {
  return buildWeeklyReport(activeState())
}

function loadReportIntoEditor(force = false) {
  const remote = remoteReportDraft()
  const textarea = elements.reportText
  if (!reportState.loaded || force) {
    textarea.value = remote ?? generatedReport()
    reportState.loaded = true
    reportState.baseDraft = remote
    reportState.dirty = false
    setReportStatus(remote !== null ? '已加载保存的周报草稿' : '已根据当前任务生成')
    return
  }
  if (reportState.dirty || document.activeElement === textarea) return
  if (remote !== reportState.baseDraft) {
    textarea.value = remote ?? generatedReport()
    reportState.baseDraft = remote
    setReportStatus(remote !== null ? '内容已从同步更新' : '已根据当前任务生成')
  } else if (remote === null) {
    const generated = generatedReport()
    if (textarea.value !== generated) {
      textarea.value = generated
      setReportStatus('任务有变化，已自动更新未编辑的周报')
    }
  }
}

async function saveReportDraft(text) {
  if (!snapshot) return
  reportState.baseDraft = text
  try {
    const response = await runCommand('report:save', { text })
    if (response.snapshot) applySnapshot(response.snapshot)
    if (elements.reportText.value === text) {
      reportState.dirty = false
      setReportStatus('草稿已保存')
    } else {
      scheduleReportSave()
    }
  } catch (error) {
    reportState.dirty = true
    setReportStatus(`保存失败：${error.message}`)
    toast(error.message, 'error')
  }
}

function scheduleReportSave() {
  if (reportState.saveTimer) clearTimeout(reportState.saveTimer)
  reportState.saveTimer = setTimeout(() => {
    reportState.saveTimer = null
    void saveReportDraft(elements.reportText.value)
  }, 550)
}

function onReportInput() {
  reportState.dirty = true
  setReportStatus('正在编辑…')
  scheduleReportSave()
}

async function regenerateReport() {
  const next = generatedReport()
  if (elements.reportText.value !== next && elements.reportText.value.trim() !== '') {
    const confirmed = await askConfirm({
      title: '重新生成本周工作？',
      message: '当前编辑器中的内容（包括手动修改）会被按最新任务重新生成的文本覆盖。',
      confirmLabel: '重新生成',
    })
    if (!confirmed) return
  }
  elements.reportText.value = next
  reportState.dirty = true
  setReportStatus('正在保存重新生成的周报…')
  await saveReportDraft(next)
}

async function copyReport() {
  const text = elements.reportText.value
  if (!text.trim()) {
    toast('没有可复制的内容', 'error')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    toast('周报已复制到剪贴板', 'success')
    return
  } catch {
    // Fall back to selection + execCommand, and leave the text selected so manual copy still works.
  }
  elements.reportText.focus()
  elements.reportText.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  if (copied) toast('周报已复制到剪贴板', 'success')
  else toast('无法自动复制，已选中全部文本，请按 Ctrl/⌘ + C 手动复制', 'error', 4200)
}

/* -------------------------------------------------------------------------- */
/* Confirm dialog and view switching                                           */
/* -------------------------------------------------------------------------- */

let confirmResolve = null

function askConfirm({ title, message, confirmLabel = '确认' }) {
  elements.confirmTitle.textContent = title
  elements.confirmMessage.textContent = message
  elements.confirmOk.textContent = confirmLabel
  elements.confirmDialog.returnValue = ''
  elements.confirmDialog.showModal()
  return new Promise((resolve) => {
    confirmResolve = resolve
  })
}

function onConfirmClosed() {
  const confirmed = elements.confirmDialog.returnValue === 'confirm'
  const resolve = confirmResolve
  confirmResolve = null
  if (resolve) resolve(confirmed)
}

function switchView(view) {
  currentView = view
  for (const tab of elements.viewTabs) {
    const active = tab.dataset.view === view
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
  }
  for (const [name, section] of Object.entries(elements.views)) {
    section.hidden = name !== view
  }
  if (view === 'report') loadReportIntoEditor()
  if (view === 'tasks') renderTasks()
  if (view === 'archive') renderArchive()
}

function renderAll() {
  if (!snapshot) return
  renderTopbar()
  renderBanner()
  renderSidebar()
  renderTasks()
  renderArchive()
  if (currentView === 'report') loadReportIntoEditor()
  elements.views.report.hidden = currentView !== 'report'
}

/* -------------------------------------------------------------------------- */
/* Event wiring                                                                */
/* -------------------------------------------------------------------------- */

function bindEvents() {
  elements.syncChip.addEventListener('click', openOptions)
  elements.openOptionsBtn.addEventListener('click', openOptions)
  elements.bannerAction.addEventListener('click', openOptions)
  elements.addListBtn.addEventListener('click', () => openListDialog({ type: 'create' }))

  for (const tab of elements.viewTabs) {
    tab.addEventListener('click', () => switchView(tab.dataset.view))
  }

  elements.quickAdd.addEventListener('submit', submitQuickAdd)
  elements.taskSearch.addEventListener('input', () => setFilters({ query: elements.taskSearch.value }))
  elements.filterToggle.addEventListener('click', () => {
    elements.filterPanel.hidden = !elements.filterPanel.hidden
    elements.filterToggle.setAttribute('aria-expanded', elements.filterPanel.hidden ? 'false' : 'true')
  })
  elements.filterClearBtn.addEventListener('click', clearAllFilters)
  elements.filterPanelClear.addEventListener('click', clearAllFilters)
  elements.filterPriority.addEventListener('change', () => setFilters({ priority: elements.filterPriority.value }))
  elements.filterCompletion.addEventListener('change', () =>
    setFilters({ completion: elements.filterCompletion.value }),
  )
  elements.filterArchive.addEventListener('change', () => setFilters({ archive: elements.filterArchive.value }))
  elements.filterSuspension.addEventListener('change', () =>
    setFilters({ suspension: elements.filterSuspension.value }),
  )

  elements.listForm.addEventListener('submit', submitListForm)
  elements.taskForm.addEventListener('submit', submitTaskForm)
  elements.taskProgressRange.addEventListener('input', () => updateTaskProgressUi(elements.taskProgressRange.value))
  elements.taskProgressNumber.addEventListener('input', () => {
    const value = Number(elements.taskProgressNumber.value)
    if (Number.isFinite(value)) updateTaskProgressUi(value)
  })

  elements.archiveSearch.addEventListener('input', () => {
    archiveQuery = elements.archiveSearch.value
    archiveSelection.clear()
    renderArchive()
  })
  elements.archiveListFilter.addEventListener('change', () => {
    archiveListFilter = elements.archiveListFilter.value
    archiveSelection.clear()
    renderArchive()
  })
  elements.archiveRestoreTarget.addEventListener('change', () => {
    archiveRestoreTarget = elements.archiveRestoreTarget.value
  })
  elements.archiveSelectAll.addEventListener('change', () => {
    const visible = visibleArchiveTasks()
    if (elements.archiveSelectAll.checked) {
      archiveSelection = new Set(visible.map((task) => task.id))
    } else {
      archiveSelection.clear()
    }
    renderArchive()
  })
  elements.archiveBulkRestore.addEventListener('click', async () => {
    const ids = selectedArchiveIds()
    if (ids.length === 0) return
    try {
      const payload = { taskIds: ids }
      if (archiveRestoreTarget) payload.targetListId = archiveRestoreTarget
      await runCommand('task:restore-many', payload)
      archiveSelection.clear()
      toast(`已还原 ${ids.length} 个任务`, 'success')
    } catch (error) {
      toast(error.message, 'error')
    }
  })
  elements.archiveBulkDelete.addEventListener('click', () => requestDeleteArchived(selectedArchiveIds()))
  elements.archiveExportBtn.addEventListener('click', exportArchiveCsv)

  elements.reportText.addEventListener('input', onReportInput)
  elements.reportText.addEventListener('blur', () => {
    if (!reportState.dirty) return
    if (reportState.saveTimer) {
      clearTimeout(reportState.saveTimer)
      reportState.saveTimer = null
    }
    void saveReportDraft(elements.reportText.value)
  })
  elements.reportRegenerateBtn.addEventListener('click', regenerateReport)
  elements.reportCopyBtn.addEventListener('click', copyReport)

  document.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.addEventListener('click', () => {
      const dialog = byId(button.dataset.closeDialog)
      if (dialog?.open) dialog.close()
    })
  })
  elements.confirmDialog.addEventListener('close', onConfirmClosed)
  elements.taskDialog.addEventListener('close', () => {
    editingTaskId = null
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MSG.snapshot && message.snapshot) applySnapshot(message.snapshot)
    return false
  })

  window.addEventListener('pagehide', () => {
    if (reportState.saveTimer) {
      clearTimeout(reportState.saveTimer)
      reportState.saveTimer = null
    }
  })
}

enhanceSelects()
bindEvents()
void refreshSnapshot()
