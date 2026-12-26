/**
 * Pure TODO rules shared by the background worker, pages, and tests.
 * Nothing in this module touches browser APIs, the DOM, or the network.
 */

export const SCHEMA_VERSION = 1
export const PRIORITIES = Object.freeze(['high', 'medium', 'low'])
export const PRIORITY_WEIGHT = Object.freeze({ high: 3, medium: 2, low: 1 })
export const PRIORITY_LABELS = Object.freeze({ high: '高', medium: '中', low: '低' })
export const DEFAULT_PRIORITY = 'medium'
export const DEFAULT_LIST_NAME = '收件箱'
export const DEFAULT_PROJECT_NAME = '工作待办'
export const SETTING_KEYS = Object.freeze(['defaultPriority', 'projectName', 'reportDraft', 'reportUpdatedAt'])
/**
 * Legacy diagnostic KV keys written by older extension versions on each timer
 * tick. New versions never write or push them; they stay ignored when reading
 * existing servers so they cannot surface as business settings/issues or enter
 * JSON backups.
 */
export const LEGACY_SYNC_HEARTBEAT_KEYS = Object.freeze(['syncCount', 'lastTimerTick'])
export const REPORT_TITLE = '本周工作'
export const BACKUP_FORMAT = 'ext-work-todo-backup'
export const BACKUP_SCHEMA_VERSION = 1
export const BACKUP_MAX_BYTES = 10 * 1024 * 1024
export const BACKUP_LIMITS = Object.freeze({ lists: 1000, tasks: 20000 })
export const PROGRESS_BAND_LABELS = Object.freeze({
  zero: '未开始',
  low: '起步',
  mid: '推进中',
  high: '接近完成',
  done: '已完成',
})

export const LIMITS = Object.freeze({
  listName: 80,
  projectName: 40,
  title: 200,
  notes: 20000,
  tags: 20,
  tagLength: 40,
  report: 200000,
})

/**
 * DataRoost `doc` collection resource-ID convention:
 * `<type>-<unique suffix>`. The type prefix is the lowercase business type
 * matching the document's `kind` (`list` → `list-`, `task` → `task-`);
 * different resource types must never share a prefix. Only the segment before
 * the first hyphen identifies the type, so hyphens inside the suffix (UUID or
 * conflict-copy suffixes) never change it.
 *
 * Suffixes are generated once at creation (`crypto.randomUUID()`) and stored
 * in the persisted record; rendering, sync retries, conflict imports and JSON
 * restores preserve the ID unchanged. Bare UUIDs, numeric sequences and other
 * unprefixed IDs are not valid document resource IDs.
 */
export const DOC_ID_PREFIXES = Object.freeze({
  list: 'list-',
  task: 'task-',
})
const DOC_ID_SUFFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,189}$/

export function docTypeFromId(id) {
  if (typeof id !== 'string') return null
  const separator = id.indexOf('-')
  if (separator <= 0 || separator === id.length - 1) return null
  const prefix = id.slice(0, separator)
  return Object.prototype.hasOwnProperty.call(DOC_ID_PREFIXES, prefix) ? prefix : null
}

export function isValidDocId(id, type) {
  const prefix = DOC_ID_PREFIXES[type]
  if (!prefix || typeof id !== 'string' || !id.startsWith(prefix)) return false
  return DOC_ID_SUFFIX_RE.test(id.slice(prefix.length))
}

export class DomainError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'DomainError'
    this.code = code
  }
}

function fail(code, message) {
  throw new DomainError(code, message)
}

export function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    lists: [],
    tasks: [],
    settings: {},
    pendingOps: [],
    conflicts: [],
    issues: [],
  }
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

export function isIsoTimestamp(value) {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value))
}

export function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function localDateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * Friday of the current Monday–Sunday week, in the caller's local timezone.
 */
export function defaultDueDate(now = new Date()) {
  const day = now.getDay() // 0 = Sunday
  const offsetFromMonday = (day + 6) % 7
  const friday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetFromMonday + 4)
  return localDateKey(friday)
}

function nextId(type, ctx = {}) {
  const prefix = DOC_ID_PREFIXES[type]
  if (!prefix) throw new Error(`unknown document type: ${type}`)
  const id = typeof ctx.id === 'function' ? ctx.id(type) : `${prefix}${crypto.randomUUID()}`
  if (!isValidDocId(id, type)) throw new Error('id generator returned an invalid id')
  return id
}

function nowOf(ctx = {}) {
  return typeof ctx.now === 'string' ? ctx.now : new Date().toISOString()
}

export function priorityWeight(priority) {
  return PRIORITY_WEIGHT[priority] ?? 0
}

/**
 * Colour band for a progress value shown in the UI:
 * 0 → zero, 1–30 → low, 31–70 → mid, 71–99 → high, 100 → done.
 */
export function progressBand(value) {
  const progress = Number(value)
  if (!Number.isFinite(progress) || progress <= 0) return 'zero'
  if (progress >= 100) return 'done'
  if (progress <= 30) return 'low'
  if (progress <= 70) return 'mid'
  return 'high'
}

export function normalizeTags(input) {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.replaceAll('，', ',').split(',')
      : []
  const seen = new Set()
  const tags = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const tag = item.trim().replace(/^#+/, '').trim()
    if (!tag) continue
    if (tag.length > LIMITS.tagLength) {
      fail('invalid_tags', `单个标签不能超过 ${LIMITS.tagLength} 个字符`)
    }
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  if (tags.length > LIMITS.tags) {
    fail('invalid_tags', `标签不能超过 ${LIMITS.tags} 个`)
  }
  return tags
}

export function validatePriority(value) {
  if (!PRIORITIES.includes(value)) fail('invalid_priority', '优先级必须是 high、medium 或 low')
  return value
}

function validateTitle(value) {
  if (typeof value !== 'string') fail('invalid_title', '任务标题不能为空')
  const title = value.trim()
  if (!title) fail('invalid_title', '任务标题不能为空')
  if (title.length > LIMITS.title) fail('invalid_title', `任务标题不能超过 ${LIMITS.title} 个字符`)
  if (/[\r\n]/.test(title)) fail('invalid_title', '任务标题不能包含换行')
  return title
}

function validateListName(value) {
  if (typeof value !== 'string') fail('invalid_list_name', '列表名称不能为空')
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name) fail('invalid_list_name', '列表名称不能为空')
  if (name.length > LIMITS.listName) {
    fail('invalid_list_name', `列表名称不能超过 ${LIMITS.listName} 个字符`)
  }
  return name
}

export function validateProjectName(value) {
  if (typeof value !== 'string') fail('invalid_project_name', '显示名称必须是文本')
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name) fail('invalid_project_name', '显示名称不能为空')
  if (name.length > LIMITS.projectName) {
    fail('invalid_project_name', `显示名称不能超过 ${LIMITS.projectName} 个字符`)
  }
  return name
}

export function effectiveProjectName(settings) {
  const value = settings?.projectName
  if (typeof value === 'string') {
    const name = value.trim().replace(/\s+/g, ' ')
    if (name && name.length <= LIMITS.projectName) return name
  }
  return DEFAULT_PROJECT_NAME
}

function validateNotes(value) {
  if (value == null) return ''
  if (typeof value !== 'string') fail('invalid_notes', '备注必须是文本')
  if (value.length > LIMITS.notes) fail('invalid_notes', `备注不能超过 ${LIMITS.notes} 个字符`)
  return value
}

function validateId(value, label = '记录') {
  if (typeof value !== 'string' || !value.trim()) fail('invalid_id', `${label} ID 无效`)
  return value
}

function normalizePrioritiesForCompare(priority) {
  return PRIORITIES.includes(priority) ? priority : DEFAULT_PRIORITY
}

/* -------------------------------------------------------------------------- */
/* Ordering                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Default task order:
 * incomplete → unsuspended → manual order → priority (high first) → updatedAt desc → id.
 */
export function compareTasks(a, b) {
  const done = Number(Boolean(a.completed)) - Number(Boolean(b.completed))
  if (done !== 0) return done
  const suspended = Number(Boolean(a.suspended)) - Number(Boolean(b.suspended))
  if (suspended !== 0) return suspended
  const order = (Number(a.order) || 0) - (Number(b.order) || 0)
  if (order !== 0) return order
  const priority = priorityWeight(b.priority) - priorityWeight(a.priority)
  if (priority !== 0) return priority
  const updated = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
  if (updated !== 0) return updated
  return String(a.id).localeCompare(String(b.id))
}

export function compareLists(a, b) {
  const order = (Number(a.order) || 0) - (Number(b.order) || 0)
  if (order !== 0) return order
  const created = String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
  if (created !== 0) return created
  return String(a.id).localeCompare(String(b.id))
}

export function activeLists(state) {
  return asArray(state?.lists)
    .filter((list) => list && !list.deletedAt)
    .slice()
    .sort(compareLists)
}

export function sortedListTasks(state, listId) {
  return asArray(state?.tasks)
    .filter((task) => task && task.listId === listId)
    .slice()
    .sort(compareTasks)
}

function topOrderForList(tasks, listId) {
  const orders = tasks
    .filter((task) => task && task.listId === listId)
    .map((task) => Number(task.order))
    .filter(Number.isFinite)
  return Math.min(0, ...orders) - 1
}

function getActiveList(state, listId) {
  const list = state.lists.find((item) => item.id === listId && !item.deletedAt)
  if (!list) fail('invalid_list', '目标列表不存在或已删除')
  return list
}

function getTask(state, taskId) {
  const task = state.tasks.find((item) => item.id === taskId)
  if (!task) fail('task_not_found', '任务不存在')
  return task
}

function replaceTask(state, updated) {
  return {
    ...state,
    tasks: state.tasks.map((task) => (task.id === updated.id ? updated : task)),
  }
}

function makeList(name, order, ctx) {
  const now = nowOf(ctx)
  return {
    id: nextId('list', ctx),
    name,
    order,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                    */
/* -------------------------------------------------------------------------- */

export function createList(state, payload = {}, ctx = {}) {
  const name = validateListName(payload.name)
  const order =
    state.lists.filter((list) => !list.deletedAt).reduce((max, list) => Math.max(max, Number(list.order) || 0), 0) +
    1000
  const list = makeList(name, order, ctx)
  return {
    state: { ...state, lists: [...state.lists, list] },
    result: { listId: list.id },
  }
}

export function renameList(state, payload = {}, ctx = {}) {
  const listId = validateId(payload.listId, '列表')
  const name = validateListName(payload.name)
  const existing = getActiveList(state, listId)
  const updated = { ...existing, name, updatedAt: nowOf(ctx) }
  return {
    state: { ...state, lists: state.lists.map((item) => (item.id === listId ? updated : item)) },
    result: { listId },
  }
}

export function reorderLists(state, payload = {}, ctx = {}) {
  const ids = Array.isArray(payload.listIds) ? payload.listIds : null
  if (!ids) fail('invalid_reorder', '列表顺序参数无效')
  const active = activeLists(state)
  if (ids.length !== active.length || new Set(ids).size !== ids.length) {
    fail('invalid_reorder', '列表顺序与当前列表不一致，请刷新后重试')
  }
  const activeIds = new Set(active.map((list) => list.id))
  if (!ids.every((id) => activeIds.has(id))) {
    fail('invalid_reorder', '列表顺序包含未知列表，请刷新后重试')
  }
  const now = nowOf(ctx)
  const positions = new Map(ids.map((id, index) => [id, index]))
  return {
    state: {
      ...state,
      lists: state.lists.map((list) =>
        positions.has(list.id)
          ? { ...list, order: (positions.get(list.id) + 1) * 1000, updatedAt: now }
          : list,
      ),
    },
    result: {},
  }
}

export function deleteList(state, payload = {}, ctx = {}) {
  const listId = validateId(payload.listId, '列表')
  const existing = getActiveList(state, listId)
  const now = nowOf(ctx)
  const lists = state.lists.map((list) =>
    list.id === listId ? { ...existing, deletedAt: now, updatedAt: now } : list,
  )
  const archivedIds = []
  const tasks = state.tasks.map((task) => {
    if (task.listId !== listId || task.archived) return task
    archivedIds.push(task.id)
    return { ...task, archived: true, archivedAt: now, updatedAt: now }
  })
  return {
    state: { ...state, lists, tasks },
    result: { listId, archivedTaskIds: archivedIds },
  }
}

export function createTask(state, payload = {}, ctx = {}) {
  const title = validateTitle(payload.title)
  const now = nowOf(ctx)
  let lists = state.lists
  let target = null
  if (payload.listId) {
    target = getActiveList(state, payload.listId)
  } else {
    const active = activeLists(state)
    if (active.length > 0) {
      target = active[0]
    } else {
      target = makeList(DEFAULT_LIST_NAME, 1000, ctx)
      lists = [...state.lists, target]
    }
  }
  const priority = PRIORITIES.includes(payload.priority)
    ? payload.priority
    : PRIORITIES.includes(state.settings?.defaultPriority)
      ? state.settings.defaultPriority
      : DEFAULT_PRIORITY
  const dueDate = payload.dueDate && isIsoDate(payload.dueDate) ? payload.dueDate : defaultDueDate(new Date(now))
  const task = {
    id: nextId('task', ctx),
    listId: target.id,
    title,
    priority,
    dueDate,
    tags: [],
    notes: '',
    progress: 0,
    completed: false,
    suspended: false,
    archived: false,
    archivedAt: null,
    order: topOrderForList(state.tasks, target.id),
    createdAt: now,
    updatedAt: now,
  }
  return {
    state: { ...state, lists, tasks: [...state.tasks, task] },
    result: { taskId: task.id, listId: target.id },
  }
}

export function updateTask(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  const patch = asObject(payload.patch)
  const existing = getTask(state, taskId)
  if (existing.archived) {
    const allowed = ['title', 'priority', 'dueDate', 'tags', 'notes']
    if (Object.keys(patch).some((key) => !allowed.includes(key))) {
      fail('task_archived', '已归档任务只能修改标题、优先级、截止日期、标签和备注')
    }
  }
  const updated = { ...existing }
  const now = nowOf(ctx)

  if ('title' in patch) updated.title = validateTitle(patch.title)
  if ('priority' in patch) updated.priority = validatePriority(patch.priority)
  if ('dueDate' in patch) {
    if (!isIsoDate(patch.dueDate)) fail('invalid_due_date', '截止日期格式必须为 YYYY-MM-DD')
    updated.dueDate = patch.dueDate
  }
  if ('tags' in patch) updated.tags = normalizeTags(patch.tags)
  if ('notes' in patch) updated.notes = validateNotes(patch.notes)
  if ('progress' in patch) {
    const progress = normalizeProgress(patch.progress)
    updated.progress = progress
    updated.completed = progress === 100
  }
  if ('listId' in patch && patch.listId !== existing.listId) {
    const target = getActiveList(state, validateId(patch.listId, '列表'))
    updated.listId = target.id
    updated.order = topOrderForList(state.tasks, target.id)
  }
  updated.updatedAt = now
  return { state: replaceTask(state, updated), result: { taskId } }
}

function normalizeProgress(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    fail('invalid_progress', '进度必须是 0–100 的整数')
  }
  if (value < 0 || value > 100) fail('invalid_progress', '进度必须在 0–100 之间')
  return value
}

export function setTaskProgress(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  const progress = normalizeProgress(payload.progress)
  const existing = getTask(state, taskId)
  if (existing.archived) fail('task_archived', '已归档任务不能修改进度')
  const updated = {
    ...existing,
    progress,
    completed: progress === 100,
    updatedAt: nowOf(ctx),
  }
  return { state: replaceTask(state, updated), result: { taskId } }
}

export function setTaskCompleted(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  if (typeof payload.completed !== 'boolean') fail('invalid_completed', '完成状态参数无效')
  const existing = getTask(state, taskId)
  if (existing.archived) fail('task_archived', '已归档任务不能修改完成状态')
  const progress = payload.completed ? 100 : 0
  const updated = {
    ...existing,
    progress,
    completed: payload.completed,
    updatedAt: nowOf(ctx),
  }
  return { state: replaceTask(state, updated), result: { taskId } }
}

export function setTaskSuspended(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  if (typeof payload.suspended !== 'boolean') fail('invalid_suspended', '挂起状态参数无效')
  const existing = getTask(state, taskId)
  if (existing.archived) fail('task_archived', '已归档任务不能修改挂起状态')
  const updated = { ...existing, suspended: payload.suspended, updatedAt: nowOf(ctx) }
  return { state: replaceTask(state, updated), result: { taskId } }
}

export function archiveTask(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  const existing = getTask(state, taskId)
  if (existing.archived) return { state, result: { taskId } }
  const now = nowOf(ctx)
  const updated = { ...existing, archived: true, archivedAt: now, updatedAt: now }
  return { state: replaceTask(state, updated), result: { taskId } }
}

function ensureDefaultList(state, ctx) {
  const active = activeLists(state)
  if (active.length > 0) return { state, list: active[0] }
  const list = makeList(DEFAULT_LIST_NAME, 1000, ctx)
  return { state: { ...state, lists: [...state.lists, list] }, list }
}

function restoreOne(state, taskId, requestedListId, ctx, now) {
  const existing = getTask(state, taskId)
  if (!existing.archived) fail('task_not_archived', '只有已归档任务可以还原')
  let working = state
  let target = null
  if (requestedListId) {
    target = working.lists.find((list) => list.id === requestedListId && !list.deletedAt) || null
    if (!target) fail('invalid_list', '还原目标列表不存在或已删除')
  } else {
    target = working.lists.find((list) => list.id === existing.listId && !list.deletedAt) || null
    if (!target) {
      const ensured = ensureDefaultList(working, ctx)
      working = ensured.state
      target = ensured.list
    }
  }
  const listChanged = target.id !== existing.listId
  const updated = {
    ...existing,
    listId: target.id,
    archived: false,
    archivedAt: null,
    order: listChanged ? topOrderForList(working.tasks, target.id) : existing.order,
    updatedAt: now,
  }
  return { state: replaceTask(working, updated), taskId }
}

export function restoreTask(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  if (payload.targetListId != null) validateId(payload.targetListId, '列表')
  const now = nowOf(ctx)
  const outcome = restoreOne(state, taskId, payload.targetListId || null, ctx, now)
  return { state: outcome.state, result: { taskId, listId: outcome.state.tasks.find((t) => t.id === taskId).listId } }
}

export function restoreTasks(state, payload = {}, ctx = {}) {
  const ids = Array.isArray(payload.taskIds) ? [...new Set(payload.taskIds)] : []
  if (ids.length === 0) fail('invalid_restore', '请选择要还原的任务')
  const now = nowOf(ctx)
  let working = state
  for (const taskId of ids) {
    validateId(taskId, '任务')
    working = restoreOne(working, taskId, payload.targetListId || null, ctx, now).state
  }
  return { state: working, result: { taskIds: ids } }
}

export function deleteArchivedTasks(state, payload = {}) {
  const ids = Array.isArray(payload.taskIds) ? [...new Set(payload.taskIds)] : []
  if (ids.length === 0) fail('invalid_delete', '请选择要永久删除的任务')
  const byId = new Map(state.tasks.map((task) => [task.id, task]))
  for (const id of ids) {
    const task = byId.get(id)
    if (!task) fail('task_not_found', '部分任务不存在，请刷新后重试')
    if (!task.archived) fail('task_not_archived', '只能永久删除已归档任务')
  }
  const remove = new Set(ids)
  return {
    state: { ...state, tasks: state.tasks.filter((task) => !remove.has(task.id)) },
    result: { taskIds: ids, deletedCount: ids.length },
  }
}

export function reorderTasks(state, payload = {}, ctx = {}) {
  const taskId = validateId(payload.taskId, '任务')
  const targetId = validateId(payload.targetId, '目标任务')
  const position = payload.position === 'after' ? 'after' : 'before'
  const moved = getTask(state, taskId)
  const target = getTask(state, targetId)
  if (moved.id === target.id) return { state, result: { taskId } }
  if (moved.archived || target.archived) fail('invalid_reorder', '已归档任务不能拖动排序')
  if (moved.listId !== target.listId) fail('invalid_reorder_group', '只能在同一列表内调整顺序')
  if (moved.completed !== target.completed || moved.suspended !== target.suspended) {
    fail('invalid_reorder_group', '只能在同一完成/挂起分组内拖动；跨分组请切换完成或挂起状态')
  }
  const cohort = state.tasks
    .filter(
      (task) =>
        task.listId === moved.listId &&
        !task.archived &&
        task.completed === moved.completed &&
        task.suspended === moved.suspended,
    )
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id).localeCompare(String(b.id)))
  const without = cohort.filter((task) => task.id !== taskId)
  const targetIndex = without.findIndex((task) => task.id === targetId)
  const insertAt = position === 'after' ? targetIndex + 1 : targetIndex
  if (targetIndex < 0) fail('task_not_found', '目标任务不存在')
  without.splice(insertAt, 0, moved)
  const now = nowOf(ctx)
  const orders = new Map(without.map((task, index) => [task.id, (index + 1) * 1000]))
  return {
    state: {
      ...state,
      tasks: state.tasks.map((task) => {
        if (!orders.has(task.id)) return task
        const nextOrder = orders.get(task.id)
        if (task.id === taskId) return { ...task, order: nextOrder, updatedAt: now }
        return task.order === nextOrder ? task : { ...task, order: nextOrder }
      }),
    },
    result: { taskId },
  }
}

export function setDefaultPriority(state, payload = {}) {
  const priority = validatePriority(payload.priority)
  return {
    state: {
      ...state,
      settings: { ...state.settings, defaultPriority: priority },
    },
    result: {},
  }
}

export function setProjectName(state, payload = {}) {
  const name = validateProjectName(payload.name)
  return {
    state: {
      ...state,
      settings: { ...state.settings, projectName: name },
    },
    result: { projectName: name },
  }
}

export function saveReportDraft(state, payload = {}, ctx = {}) {
  const text = typeof payload.text === 'string' ? payload.text : fail('invalid_report', '周报草稿必须是文本')
  if (text.length > LIMITS.report) fail('invalid_report', `周报草稿不能超过 ${LIMITS.report} 个字符`)
  const now = nowOf(ctx)
  return {
    state: {
      ...state,
      settings: { ...state.settings, reportDraft: text, reportUpdatedAt: now },
    },
    result: {},
  }
}

/* -------------------------------------------------------------------------- */
/* Whole-data JSON backup / restore                                            */
/* -------------------------------------------------------------------------- */

function backupError(message) {
  fail('invalid_backup', message)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Serialize all business data (lists, tasks, settings) into a portable backup.
 * DataRoost config/token, sync queues, conflicts and issues are never included.
 */
export function createDataBackup(state, options = {}) {
  const exportedAt =
    typeof options.exportedAt === 'string' && isIsoTimestamp(options.exportedAt)
      ? options.exportedAt
      : new Date().toISOString()
  const appVersion = typeof options.appVersion === 'string' ? options.appVersion : null
  const settings = {}
  for (const key of SETTING_KEYS) {
    if (typeof state?.settings?.[key] === 'string') settings[key] = state.settings[key]
  }
  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    app: { name: 'Work Todo', version: appVersion },
    data: {
      lists: asArray(state?.lists).map((list) => ({
        id: list.id,
        name: list.name,
        order: list.order,
        createdAt: list.createdAt,
        updatedAt: list.updatedAt,
        deletedAt: list.deletedAt ?? null,
      })),
      tasks: asArray(state?.tasks).map((task) => ({
        id: task.id,
        listId: task.listId,
        title: task.title,
        priority: task.priority,
        dueDate: task.dueDate,
        tags: [...asArray(task.tags)],
        notes: task.notes || '',
        progress: task.progress,
        completed: Boolean(task.completed),
        suspended: Boolean(task.suspended),
        archived: Boolean(task.archived),
        archivedAt: task.archivedAt ?? null,
        order: task.order,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      })),
      settings,
    },
  }
}

function readBackupObject(input) {
  if (typeof input !== 'string') return input
  if (input.length > BACKUP_MAX_BYTES) {
    backupError(`备份文件不能超过 ${BACKUP_MAX_BYTES / (1024 * 1024)} MB`)
  }
  try {
    return JSON.parse(input)
  } catch (error) {
    backupError(`JSON 解析失败：${error.message}`)
  }
}

function parseBackupListId(raw, index) {
  if (!isPlainObject(raw)) backupError(`第 ${index + 1} 个列表格式无效`)
  if (!isValidDocId(raw.id, 'list')) {
    backupError(`第 ${index + 1} 个列表的 id 无效（应为 list-<唯一后缀>，且后缀以字母或数字开头，只含字母、数字、点、下划线、连字符或冒号）`)
  }
  return raw.id
}

function parseBackupList(raw, index) {
  const id = parseBackupListId(raw, index)
  let name
  try {
    name = validateListName(raw.name)
  } catch (error) {
    backupError(`列表 ${id}：${error.message}`)
  }
  if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) {
    backupError(`列表 ${id} 的 order 必须是有限数字`)
  }
  if (!isIsoTimestamp(raw.createdAt)) backupError(`列表 ${id} 的 createdAt 不是有效的 ISO 时间`)
  if (!isIsoTimestamp(raw.updatedAt)) backupError(`列表 ${id} 的 updatedAt 不是有效的 ISO 时间`)
  let deletedAt = null
  if (raw.deletedAt != null) {
    if (!isIsoTimestamp(raw.deletedAt)) backupError(`列表 ${id} 的 deletedAt 不是有效的 ISO 时间`)
    deletedAt = raw.deletedAt
  }
  return {
    id,
    name,
    order: raw.order,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    deletedAt,
  }
}

function parseBackupTask(raw, index, listIds) {
  if (!isPlainObject(raw)) backupError(`第 ${index + 1} 个任务格式无效`)
  if (!isValidDocId(raw.id, 'task')) {
    backupError(`第 ${index + 1} 个任务的 id 无效（应为 task-<唯一后缀>，且后缀以字母或数字开头，只含字母、数字、点、下划线、连字符或冒号）`)
  }
  const id = raw.id
  if (typeof raw.listId !== 'string' || !listIds.has(raw.listId)) {
    backupError(`任务 ${id} 引用了不存在的列表`)
  }
  let title
  let tags
  let notes
  let priority
  try {
    title = validateTitle(raw.title)
    if (raw.tags != null && !Array.isArray(raw.tags)) backupError(`任务 ${id} 的 tags 必须是数组`)
    tags = normalizeTags(raw.tags)
    notes = validateNotes(raw.notes)
    priority = validatePriority(raw.priority)
  } catch (error) {
    if (error instanceof DomainError && error.code === 'invalid_backup') throw error
    backupError(`任务 ${id}：${error.message}`)
  }
  if (!isIsoDate(raw.dueDate)) backupError(`任务 ${id} 的 dueDate 必须是 YYYY-MM-DD`)
  if (!Number.isInteger(raw.progress) || raw.progress < 0 || raw.progress > 100) {
    backupError(`任务 ${id} 的 progress 必须是 0–100 的整数`)
  }
  if (typeof raw.completed !== 'boolean') backupError(`任务 ${id} 的 completed 必须是布尔值`)
  if (raw.completed !== (raw.progress === 100)) {
    backupError(`任务 ${id} 的 completed 与 progress 不一致`)
  }
  if (typeof raw.suspended !== 'boolean') backupError(`任务 ${id} 的 suspended 必须是布尔值`)
  if (typeof raw.archived !== 'boolean') backupError(`任务 ${id} 的 archived 必须是布尔值`)
  let archivedAt = null
  if (raw.archivedAt != null) {
    if (!isIsoTimestamp(raw.archivedAt)) backupError(`任务 ${id} 的 archivedAt 不是有效的 ISO 时间`)
    archivedAt = raw.archivedAt
  }
  if (raw.archived && !archivedAt) backupError(`任务 ${id} 已归档但缺少 archivedAt`)
  if (!raw.archived && archivedAt) backupError(`任务 ${id} 未归档但包含 archivedAt`)
  if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) {
    backupError(`任务 ${id} 的 order 必须是有限数字`)
  }
  if (!isIsoTimestamp(raw.createdAt)) backupError(`任务 ${id} 的 createdAt 不是有效的 ISO 时间`)
  if (!isIsoTimestamp(raw.updatedAt)) backupError(`任务 ${id} 的 updatedAt 不是有效的 ISO 时间`)
  return {
    id,
    listId: raw.listId,
    title,
    priority,
    dueDate: raw.dueDate,
    tags,
    notes,
    progress: raw.progress,
    completed: raw.completed,
    suspended: raw.suspended,
    archived: raw.archived,
    archivedAt,
    order: raw.order,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
}

function parseBackupSettings(raw) {
  if (!isPlainObject(raw)) backupError('备份的 data.settings 必须是对象')
  for (const key of Object.keys(raw)) {
    if (!SETTING_KEYS.includes(key)) backupError(`备份设置中包含不支持的键：${key}`)
  }
  const settings = {}
  if ('defaultPriority' in raw) {
    try {
      settings.defaultPriority = validatePriority(raw.defaultPriority)
    } catch (error) {
      backupError(`设置 defaultPriority：${error.message}`)
    }
  }
  if ('projectName' in raw) {
    try {
      settings.projectName = validateProjectName(raw.projectName)
    } catch (error) {
      backupError(`设置 projectName：${error.message}`)
    }
  }
  if ('reportDraft' in raw) {
    if (typeof raw.reportDraft !== 'string') backupError('设置 reportDraft 必须是文本')
    if (raw.reportDraft.length > LIMITS.report) backupError('设置 reportDraft 超过最大长度')
    settings.reportDraft = raw.reportDraft
  }
  if ('reportUpdatedAt' in raw) {
    if (!isIsoTimestamp(raw.reportUpdatedAt)) backupError('设置 reportUpdatedAt 不是有效的 ISO 时间')
    settings.reportUpdatedAt = raw.reportUpdatedAt
  }
  return settings
}

/**
 * Validate and normalize a JSON backup string or object. Throws DomainError
 * with code "invalid_backup" and a user-readable message on any problem.
 */
export function parseDataBackup(input) {
  const raw = readBackupObject(input)
  if (!isPlainObject(raw)) backupError('备份内容必须是一个 JSON 对象')
  if (raw.format !== BACKUP_FORMAT) {
    backupError(`不是有效的 ext-work-todo 备份文件（format 应为 "${BACKUP_FORMAT}"）`)
  }
  if (raw.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    backupError(`不支持的备份版本：${String(raw.schemaVersion)}（当前仅支持版本 ${BACKUP_SCHEMA_VERSION}）`)
  }
  const data = raw.data
  if (!isPlainObject(data)) backupError('备份缺少 data 对象')
  if (!Array.isArray(data.lists) || !Array.isArray(data.tasks)) {
    backupError('备份的 data.lists 与 data.tasks 必须是数组')
  }
  if (data.lists.length > BACKUP_LIMITS.lists) {
    backupError(`列表数量超过上限 ${BACKUP_LIMITS.lists}`)
  }
  if (data.tasks.length > BACKUP_LIMITS.tasks) {
    backupError(`任务数量超过上限 ${BACKUP_LIMITS.tasks}`)
  }

  const listIds = new Set()
  const lists = data.lists.map((item, index) => {
    const list = parseBackupList(item, index)
    if (listIds.has(list.id)) backupError(`列表 ID 重复：${list.id}`)
    listIds.add(list.id)
    return list
  })

  const taskIds = new Set()
  const tasks = data.tasks.map((item, index) => {
    const task = parseBackupTask(item, index, listIds)
    if (taskIds.has(task.id)) backupError(`任务 ID 重复：${task.id}`)
    taskIds.add(task.id)
    return task
  })

  const settings = data.settings === undefined ? {} : parseBackupSettings(data.settings)
  return { lists, tasks, settings }
}

export function importDataBackup(state, payload = {}) {
  const source = isPlainObject(payload) && 'backup' in payload ? payload.backup : payload
  const parsed = parseDataBackup(source)
  return {
    state: {
      ...state,
      schemaVersion: SCHEMA_VERSION,
      lists: parsed.lists,
      tasks: parsed.tasks,
      settings: parsed.settings,
    },
    result: {
      listCount: parsed.lists.length,
      taskCount: parsed.tasks.length,
      archivedTaskCount: parsed.tasks.filter((task) => task.archived).length,
      settingCount: Object.keys(parsed.settings).length,
    },
  }
}

export const COMMANDS = Object.freeze({
  'list:create': createList,
  'list:rename': renameList,
  'list:delete': deleteList,
  'list:reorder': reorderLists,
  'task:create': createTask,
  'task:update': updateTask,
  'task:set-progress': setTaskProgress,
  'task:set-completed': setTaskCompleted,
  'task:set-suspended': setTaskSuspended,
  'task:archive': archiveTask,
  'task:restore': restoreTask,
  'task:restore-many': restoreTasks,
  'task:delete-archived': deleteArchivedTasks,
  'task:reorder': reorderTasks,
  'settings:set-default-priority': setDefaultPriority,
  'settings:set-project-name': setProjectName,
  'report:save': saveReportDraft,
  'data:import-backup': importDataBackup,
})

export function applyCommand(state, type, payload = {}, ctx = {}) {
  const command = COMMANDS[type]
  if (!command) fail('unknown_command', `未知操作：${String(type)}`)
  return command(state, payload, ctx)
}

/* -------------------------------------------------------------------------- */
/* Filtering, report, CSV                                                      */
/* -------------------------------------------------------------------------- */

export const DEFAULT_FILTERS = Object.freeze({
  query: '',
  priority: 'all',
  completion: 'all',
  archive: 'active',
  suspension: 'all',
  tags: [],
})

export function normalizeFilters(input = {}) {
  const filters = { ...DEFAULT_FILTERS, ...asObject(input) }
  return {
    query: typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : '',
    priority: PRIORITIES.includes(filters.priority) ? filters.priority : 'all',
    completion: ['all', 'completed', 'incomplete'].includes(filters.completion) ? filters.completion : 'all',
    archive: ['active', 'archived', 'all'].includes(filters.archive) ? filters.archive : 'active',
    suspension: ['all', 'suspended', 'active'].includes(filters.suspension) ? filters.suspension : 'all',
    tags: Array.isArray(filters.tags)
      ? [...new Set(filters.tags.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => tag.trim()))]
      : [],
  }
}

export function isDefaultFilters(input = {}) {
  const filters = normalizeFilters(input)
  return (
    filters.query === '' &&
    filters.priority === 'all' &&
    filters.completion === 'all' &&
    filters.archive === 'active' &&
    filters.suspension === 'all' &&
    filters.tags.length === 0
  )
}

export function countActiveFilters(input = {}) {
  const filters = normalizeFilters(input)
  let count = 0
  if (filters.priority !== 'all') count += 1
  if (filters.completion !== 'all') count += 1
  if (filters.archive !== 'active') count += 1
  if (filters.suspension !== 'all') count += 1
  if (filters.tags.length > 0) count += 1
  // Query is visible in its own input, so it is not counted in the filter badge.
  return count
}

export function matchesFilters(task, input = {}) {
  const filters = normalizeFilters(input)
  if (filters.priority !== 'all' && task.priority !== filters.priority) return false
  if (filters.completion === 'completed' && !task.completed) return false
  if (filters.completion === 'incomplete' && task.completed) return false
  if (filters.archive === 'active' && task.archived) return false
  if (filters.archive === 'archived' && !task.archived) return false
  if (filters.suspension === 'suspended' && !task.suspended) return false
  if (filters.suspension === 'active' && task.suspended) return false
  if (filters.query) {
    const haystack = `${task.title || ''}\n${task.notes || ''}`.toLowerCase()
    if (!haystack.includes(filters.query)) return false
  }
  if (filters.tags.length > 0) {
    const taskTags = new Set(asArray(task.tags).map((tag) => String(tag).toLowerCase()))
    if (!filters.tags.every((tag) => taskTags.has(tag.toLowerCase()))) return false
  }
  return true
}

export function filterTasks(tasks, filters = {}) {
  return asArray(tasks).filter((task) => matchesFilters(task, filters))
}

export function allTags(tasks) {
  const byKey = new Map()
  for (const task of asArray(tasks)) {
    for (const tag of asArray(task.tags)) {
      const key = String(tag).toLowerCase()
      if (!byKey.has(key)) byKey.set(key, String(tag))
    }
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

/**
 * Build the weekly report from every non-archived, non-suspended task.
 * UI filters and search do not affect the report.
 */
export function buildWeeklyReport(state) {
  const tasks = asArray(state?.tasks)
  const groups = []
  for (const list of activeLists(state)) {
    const items = tasks
      .filter((task) => task.listId === list.id && !task.archived && !task.suspended)
      .slice()
      .sort(compareTasks)
    if (items.length === 0) continue
    groups.push({ list, items })
  }
  const lines = [`${REPORT_TITLE}：`]
  if (groups.length === 0) {
    lines.push('（暂无未归档、未挂起的任务）')
    return lines.join('\n')
  }
  groups.forEach((group, groupIndex) => {
    lines.push(`${groupIndex + 1}、${group.list.name}`)
    group.items.forEach((task, taskIndex) => {
      lines.push(`  （${taskIndex + 1}）${task.title} (${task.progress}%)`)
    })
  })
  return lines.join('\n')
}

/* -------------------------------------------------------------------------- */
/* CSV                                                                         */
/* -------------------------------------------------------------------------- */

function csvCell(value, { formulaGuard = true } = {}) {
  let text = value == null ? '' : String(value)
  if (formulaGuard && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`
  return text
}

export function archiveToCsv(state, options = {}) {
  const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
  const listId = options.listId && options.listId !== 'all' ? options.listId : null
  const lists = new Map(asArray(state?.lists).map((list) => [list.id, list]))
  const rows = asArray(state?.tasks)
    .filter((task) => {
      if (!task.archived) return false
      if (listId && task.listId !== listId) return false
      if (query) {
        const haystack = `${task.title || ''}\n${task.notes || ''}`.toLowerCase()
        if (!haystack.includes(query)) return false
      }
      return true
    })
    .slice()
    .sort(compareTasks)
  const header = ['标题', '所属列表', '优先级', '截止日期', '进度(%)', '标签', '备注', '挂起', '创建时间', '更新时间', '归档时间']
  const lines = [header.map((cell) => csvCell(cell)).join(',')]
  for (const task of rows) {
    const cells = [
      task.title,
      lists.get(task.listId)?.name ?? '（列表已删除）',
      PRIORITY_LABELS[task.priority] ?? task.priority,
      task.dueDate,
      String(task.progress),
      asArray(task.tags).join('; '),
      task.notes || '',
      task.suspended ? '是' : '否',
      task.createdAt || '',
      task.updatedAt || '',
      task.archivedAt || '',
    ].map((cell, index) => csvCell(cell, { formulaGuard: index !== 4 }))
    lines.push(cells.join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/* -------------------------------------------------------------------------- */
/* Sync document mapping                                                       */
/* -------------------------------------------------------------------------- */

export function listToDoc(list) {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'list',
    id: list.id,
    name: list.name,
    order: list.order,
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
    deletedAt: list.deletedAt ?? null,
  }
}

export function taskToDoc(task) {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'task',
    id: task.id,
    listId: task.listId,
    title: task.title,
    priority: task.priority,
    dueDate: task.dueDate,
    tags: [...asArray(task.tags)],
    notes: task.notes || '',
    progress: task.progress,
    completed: Boolean(task.completed),
    suspended: Boolean(task.suspended),
    archived: Boolean(task.archived),
    archivedAt: task.archivedAt ?? null,
    order: task.order,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function optionalIso(value) {
  return value == null ? null : isIsoTimestamp(value) ? value : null
}

function validateRemoteBase(payload, expectedKind, expectedId) {
  const doc = asObject(payload)
  if (doc.schemaVersion !== SCHEMA_VERSION) return null
  if (doc.kind !== expectedKind) return null
  if (doc.id !== expectedId) return null
  if (typeof doc.createdAt !== 'string' || !isIsoTimestamp(doc.createdAt)) return null
  if (typeof doc.updatedAt !== 'string' || !isIsoTimestamp(doc.updatedAt)) return null
  return doc
}

export function docToList(payload, expectedId) {
  const doc = validateRemoteBase(payload, 'list', expectedId)
  if (!doc) return null
  let name
  try {
    name = validateListName(doc.name)
  } catch {
    return null
  }
  if (!Number.isFinite(doc.order)) return null
  if (doc.deletedAt != null && !isIsoTimestamp(doc.deletedAt)) return null
  return {
    id: doc.id,
    name,
    order: doc.order,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    deletedAt: optionalIso(doc.deletedAt),
  }
}

export function docToTask(payload, expectedId) {
  const doc = validateRemoteBase(payload, 'task', expectedId)
  if (!doc) return null
  let title
  let tags
  let notes
  try {
    title = validateTitle(doc.title)
    tags = normalizeTags(doc.tags)
    notes = validateNotes(doc.notes)
  } catch {
    return null
  }
  if (typeof doc.listId !== 'string' || !doc.listId) return null
  if (!PRIORITIES.includes(doc.priority)) return null
  if (!isIsoDate(doc.dueDate)) return null
  if (!Number.isInteger(doc.progress) || doc.progress < 0 || doc.progress > 100) return null
  if (Boolean(doc.completed) !== (doc.progress === 100)) return null
  if (!Number.isFinite(doc.order)) return null
  if (doc.archivedAt != null && !isIsoTimestamp(doc.archivedAt)) return null
  return {
    id: doc.id,
    listId: doc.listId,
    title,
    priority: doc.priority,
    dueDate: doc.dueDate,
    tags,
    notes,
    progress: doc.progress,
    completed: doc.completed,
    suspended: Boolean(doc.suspended),
    archived: Boolean(doc.archived),
    archivedAt: optionalIso(doc.archivedAt),
    order: doc.order,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

/**
 * Import a DataRoost conflict copy as an independent, active entity.
 * The original conflict copy is removed from state.conflicts; the background
 * worker separately queues deletion of the remote conflict document.
 */
export function importConflictAsEntity(state, payload = {}, ctx = {}) {
  const conflictId = validateId(payload.conflictId, '冲突记录')
  const conflicts = asArray(state.conflicts)
  const conflict = conflicts.find((item) => item.id === conflictId)
  if (!conflict) fail('conflict_not_found', '冲突副本不存在，可能已被处理')
  const originalId = conflict.originalId || originalIdFromConflict(conflictId)
  const kind = conflictKind(conflictId, conflict.payload)
  if (!kind) fail('conflict_invalid', '无法识别冲突副本的记录类型')
  const now = nowOf(ctx)
  const remaining = { ...state, conflicts: conflicts.filter((item) => item.id !== conflictId) }
  if (kind === 'list') {
    const doc = docToList(conflict.payload, originalId)
    if (!doc) fail('conflict_invalid', '冲突副本内容不完整，无法导入为列表')
    const order =
      state.lists.filter((list) => !list.deletedAt).reduce((max, list) => Math.max(max, Number(list.order) || 0), 0) +
      1000
    const list = {
      id: nextId('list', ctx),
      name: doc.name,
      order,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }
    return {
      state: { ...remaining, lists: [...state.lists, list] },
      result: { kind, id: list.id, listId: list.id },
    }
  }
  const doc = docToTask(conflict.payload, originalId)
  if (!doc) fail('conflict_invalid', '冲突副本内容不完整，无法导入为任务')
  let target = null
  if (payload.targetListId) {
    target = state.lists.find((list) => list.id === payload.targetListId && !list.deletedAt) || null
    if (!target) fail('invalid_list', '导入目标列表不存在或已删除')
  } else {
    target =
      state.lists.find((list) => list.id === doc.listId && !list.deletedAt) || activeLists(state)[0] || null
  }
  let lists = state.lists
  if (!target) {
    target = makeList(DEFAULT_LIST_NAME, 1000, ctx)
    lists = [...state.lists, target]
  }
  const task = {
    id: nextId('task', ctx),
    listId: target.id,
    title: doc.title,
    priority: doc.priority,
    dueDate: doc.dueDate,
    tags: doc.tags,
    notes: doc.notes,
    progress: doc.progress,
    completed: doc.completed,
    suspended: doc.suspended,
    archived: false,
    archivedAt: null,
    order: topOrderForList(state.tasks, target.id),
    createdAt: now,
    updatedAt: now,
  }
  return {
    state: { ...remaining, lists, tasks: [...state.tasks, task] },
    result: { kind, id: task.id, listId: target.id },
  }
}

export function isConflictRecordId(id) {
  return typeof id === 'string' && id.includes('~conflict~')
}

export function originalIdFromConflict(conflictId) {
  if (!isConflictRecordId(conflictId)) return conflictId
  return conflictId.split('~conflict~')[0]
}

export function conflictKind(conflictId, payload) {
  const original = originalIdFromConflict(conflictId)
  const type = docTypeFromId(original)
  if (type) return type
  const kind = asObject(payload).kind
  return kind === 'list' || kind === 'task' ? kind : null
}

export function normalizeSettingsEntries(entries) {
  const settings = {}
  const unknown = []
  const map = Array.isArray(entries) ? entries : []
  for (const entry of map) {
    const key = Array.isArray(entry) ? entry[0] : entry?.key
    const value = Array.isArray(entry) ? entry[1] : entry?.value
    if (LEGACY_SYNC_HEARTBEAT_KEYS.includes(key)) continue
    if (!SETTING_KEYS.includes(key)) {
      unknown.push(String(key))
      continue
    }
    if (typeof value !== 'string') continue
    if (key === 'defaultPriority') {
      if (PRIORITIES.includes(value)) settings.defaultPriority = value
    } else if (key === 'projectName') {
      try {
        settings.projectName = validateProjectName(value)
      } catch {
        // Invalid remote settings fall back to the default display name.
      }
    } else if (key === 'reportDraft') {
      if (value.length <= LIMITS.report) settings.reportDraft = value
    } else if (key === 'reportUpdatedAt') {
      if (isIsoTimestamp(value)) settings.reportUpdatedAt = value
    }
  }
  return { settings, unknown }
}

export function effectiveDefaultPriority(settings) {
  return PRIORITIES.includes(settings?.defaultPriority) ? settings.defaultPriority : DEFAULT_PRIORITY
}

export function normalizeSettingForStorage(key, value) {
  if (!SETTING_KEYS.includes(key)) fail('invalid_setting', '未知设置项')
  if (typeof value !== 'string') fail('invalid_setting', '设置值必须是字符串')
  const text = value
  if (key === 'defaultPriority') {
    if (!PRIORITIES.includes(text)) fail('invalid_setting', '默认优先级无效')
    return text
  }
  if (key === 'projectName') return validateProjectName(text)
  if (key === 'reportDraft') {
    if (text.length > LIMITS.report) fail('invalid_setting', '周报草稿过长')
    return text
  }
  if (!isIsoTimestamp(text)) fail('invalid_setting', '周报更新时间无效')
  return text
}

export function priorityLabel(priority) {
  return PRIORITY_LABELS[priority] ?? normalizePrioritiesForCompare(priority)
}
