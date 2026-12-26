import {
  SETTING_KEYS,
  compareLists,
  compareTasks,
  conflictKind,
  docToList,
  docToTask,
  docTypeFromId,
  emptyState,
  isConflictRecordId,
  normalizeSettingsEntries,
  originalIdFromConflict,
  SCHEMA_VERSION,
} from './domain.js'

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function stringsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function safePayload(value) {
  if (value == null || typeof value !== 'object') return value ?? null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

/**
 * Normalize state read from chrome.storage.local. Unknown top-level fields are
 * dropped, while known collections fall back to safe empty values.
 */
export function normalizeState(raw) {
  const base = emptyState()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const settings = {}
  if (raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)) {
    for (const key of SETTING_KEYS) {
      if (typeof raw.settings[key] === 'string') settings[key] = raw.settings[key]
    }
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    lists: asArray(raw.lists).filter((item) => item && typeof item === 'object'),
    tasks: asArray(raw.tasks).filter((item) => item && typeof item === 'object'),
    settings,
    pendingOps: asArray(raw.pendingOps).filter((item) => item && typeof item === 'object' && item.target),
    conflicts: asArray(raw.conflicts).filter((item) => item && typeof item === 'object' && item.id),
    issues: asArray(raw.issues).filter((item) => item && typeof item === 'object'),
  }
}

export function docTarget(id) {
  return `doc:${id}`
}

export function kvTarget(key) {
  return `kv:${key}`
}

function putPendingOp(map, op, at) {
  map.set(op.target, { ...op, at })
}

/**
 * Merge changes to lists, tasks and settings into the pending projection
 * journal. Ops already present in `nextState.pendingOps` (for example a
 * conflict-copy deletion) are preserved.
 */
export function applyBusinessDiff(prevState, nextState, at) {
  const prev = normalizeState(prevState)
  const next = normalizeState(nextState)
  const map = new Map()
  for (const op of asArray(nextState.pendingOps ?? prev.pendingOps)) {
    if (op && op.target) map.set(op.target, op)
  }

  for (const kind of ['lists', 'tasks']) {
    const prevMap = new Map(prev[kind].map((item) => [item.id, item]))
    const nextMap = new Map(next[kind].map((item) => [item.id, item]))
    for (const [id, entity] of nextMap) {
      const before = prevMap.get(id)
      if (!before || !stringsEqual(before, entity)) {
        putPendingOp(map, { target: docTarget(id), kind: 'doc', id, op: 'put' }, at)
      }
    }
    for (const id of prevMap.keys()) {
      if (!nextMap.has(id)) {
        putPendingOp(map, { target: docTarget(id), kind: 'doc', id, op: 'delete' }, at)
      }
    }
  }

  for (const key of SETTING_KEYS) {
    const before = prev.settings[key]
    const after = next.settings[key]
    if (before === after) continue
    if (typeof after === 'string') {
      putPendingOp(map, { target: kvTarget(key), kind: 'kv', key, op: 'set' }, at)
    } else {
      putPendingOp(map, { target: kvTarget(key), kind: 'kv', key, op: 'remove' }, at)
    }
  }

  return [...map.values()]
}

export function withBusinessDiff(prevState, nextState, at) {
  return { ...nextState, pendingOps: applyBusinessDiff(prevState, nextState, at) }
}

export function queueDocDelete(state, id, at) {
  const map = new Map(asArray(state.pendingOps).map((op) => [op.target, op]))
  putPendingOp(map, { target: docTarget(id), kind: 'doc', id, op: 'delete' }, at)
  return [...map.values()]
}

export function fullSeedOps(state, at) {
  const ops = []
  for (const list of asArray(state.lists)) {
    ops.push({ target: docTarget(list.id), kind: 'doc', id: list.id, op: 'put', at })
  }
  for (const task of asArray(state.tasks)) {
    ops.push({ target: docTarget(task.id), kind: 'doc', id: task.id, op: 'put', at })
  }
  for (const key of SETTING_KEYS) {
    if (typeof state.settings?.[key] === 'string') {
      ops.push({ target: kvTarget(key), kind: 'kv', key, op: 'set', at })
    }
  }
  return ops
}

export function removePendingOp(state, op) {
  return asArray(state.pendingOps).filter((item) => item.target !== op.target || item.op !== op.op)
}

function issue(code, message, extra = {}) {
  return { code, message, collection: 'data', ...extra }
}

/**
 * Rebuild the canonical business data from the SDK replica's live docs and
 * KV entries. Unknown or malformed records are never deleted; they are
 * surfaced in `issues` (or `conflicts` when they are conflict copies).
 */
export function reconcileReplica({ docs, kvEntries, now }) {
  const lists = []
  const tasks = []
  const conflicts = []
  const issues = []

  // Document type is determined only by the prefix before the first hyphen.

  for (const raw of asArray(docs)) {
    const id = raw?.id
    const payload = raw?.payload
    if (typeof id !== 'string' || !id) continue
    if (isConflictRecordId(id)) {
      const originalId = originalIdFromConflict(id)
      const kind = conflictKind(id, payload)
      let valid = false
      if (kind === 'list') valid = Boolean(docToList(payload, originalId))
      else if (kind === 'task') valid = Boolean(docToTask(payload, originalId))
      conflicts.push({
        id,
        originalId,
        kind: kind || 'unknown',
        payload: safePayload(payload),
        valid,
        at: typeof raw.updated_at === 'string' && raw.updated_at ? raw.updated_at : now,
      })
      continue
    }
    const docType = docTypeFromId(id)
    if (docType === 'list') {
      const list = docToList(payload, id)
      if (list) lists.push(list)
      else issues.push(issue('invalid_record', '列表记录格式无效，已保留在同步集合中但未导入', { id, at: now }))
      continue
    }
    if (docType === 'task') {
      const task = docToTask(payload, id)
      if (task) tasks.push(task)
      else issues.push(issue('invalid_record', '任务记录格式无效，已保留在同步集合中但未导入', { id, at: now }))
      continue
    }
    issues.push(issue('unknown_record', '同步集合中存在无法识别的记录，已保留但未导入', { id, at: now }))
  }

  lists.sort(compareLists)
  tasks.sort(compareTasks)
  conflicts.sort((a, b) => a.id.localeCompare(b.id))

  const listIds = new Set(lists.map((list) => list.id))
  for (const task of tasks) {
    if (!listIds.has(task.listId)) {
      issues.push(
        issue('orphan_task', `任务「${task.title}」引用了不存在的列表，已保留但不会出现在活动列表中`, {
          id: task.id,
          at: now,
        }),
      )
    }
  }

  const entries = kvEntries && typeof kvEntries === 'object' ? Object.entries(kvEntries) : asArray(kvEntries)
  const { settings, unknown } = normalizeSettingsEntries(entries)
  for (const key of unknown) {
    issues.push({
      code: 'unknown_setting',
      message: `设置集合中存在未识别的键：${key}`,
      collection: 'settings',
      id: key,
      at: now,
    })
  }

  return { lists, tasks, settings, conflicts, issues }
}

export function mergeIssues(baseIssues, extraIssues, limit = 50) {
  const combined = [...asArray(extraIssues), ...asArray(baseIssues)]
  const seen = new Set()
  const result = []
  for (const item of combined) {
    if (!item || typeof item !== 'object') continue
    const key = `${item.code}|${item.collection || ''}|${item.id || ''}|${item.message || ''}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
    if (result.length >= limit) break
  }
  return result
}

export function aggregateStats(dataStats, kvStats) {
  const a = dataStats || {}
  const b = kvStats || {}
  return {
    initialized: Boolean(a.initialized) && Boolean(b.initialized),
    pendingCount: (Number(a.pendingCount) || 0) + (Number(b.pendingCount) || 0),
    failedCount: (Number(a.failedCount) || 0) + (Number(b.failedCount) || 0),
    recordCount: (Number(a.recordCount) || 0) + (Number(b.recordCount) || 0),
    tombstoneCount: (Number(a.tombstoneCount) || 0) + (Number(b.tombstoneCount) || 0),
  }
}
