import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCommand,
  archiveTask,
  emptyState,
  listToDoc,
  setDefaultPriority,
  taskToDoc,
} from '../../src/domain.js'
import {
  aggregateStats,
  applyBusinessDiff,
  fullSeedOps,
  normalizeState,
  queueDocDelete,
  reconcileReplica,
  removePendingOp,
} from '../../src/sync-core.js'

function ctx() {
  return {
    now: '2026-12-26T04:00:00.000Z',
    id: (() => {
      let n = 0
      return (prefix) => `${prefix}-sync-${++n}`
    })(),
  }
}

test('state normalization fills defaults and drops unknown top-level fields', () => {
  const normalized = normalizeState({
    lists: [{ id: 'list-1' }],
    tasks: 'bad',
    settings: { defaultPriority: 'high', unknown: 'x', reportDraft: 99 },
    pendingOps: [{ target: 'doc:list-1', op: 'put' }, null],
    conflicts: [{ id: 'c' }],
    issues: [{ code: 'x' }],
    huge: 'ignored',
  })
  assert.equal(normalized.schemaVersion, 1)
  assert.equal(normalized.lists.length, 1)
  assert.deepEqual(normalized.tasks, [])
  assert.deepEqual(normalized.settings, { defaultPriority: 'high' })
  assert.equal(normalized.pendingOps.length, 1)
  assert.equal('huge' in normalized, false)
  assert.deepEqual(normalizeState(null), emptyState())
})

test('business diffs queue creates, updates, deletes, and setting changes by target', () => {
  const c = ctx()
  let state = emptyState()
  state = applyCommand(state, 'list:create', { name: '工作' }, { ...c, now: '2026-12-26T04:00:00.000Z' }).state
  const listId = state.lists[0].id
  state = applyCommand(state, 'task:create', { listId, title: 'A' }, { ...c, now: '2026-12-26T04:01:00.000Z' }).state
  const taskId = state.tasks[0].id
  let next = { ...state, pendingOps: applyBusinessDiff(emptyState(), state, '2026-12-26T04:02:00.000Z') }
  assert.deepEqual(
    next.pendingOps.map((op) => [op.target, op.op]).sort(),
    [
      [`doc:${listId}`, 'put'],
      [`doc:${taskId}`, 'put'],
    ].sort(),
  )

  // No change means no new pending op.
  const same = { ...next, pendingOps: applyBusinessDiff(next, next, '2026-12-26T04:03:00.000Z') }
  assert.equal(same.pendingOps.length, 2)
  assert.equal(same.pendingOps[0].at, '2026-12-26T04:02:00.000Z')

  // Updating a task replaces its pending op instead of adding another.
  next = applyCommand(next, 'task:set-progress', { taskId, progress: 50 }, { now: '2026-12-26T04:04:00.000Z' })
  let withOps = { ...next.state, pendingOps: applyBusinessDiff(state, next.state, '2026-12-26T04:04:00.000Z') }
  assert.equal(withOps.pendingOps.length, 2)
  assert.equal(withOps.pendingOps.find((op) => op.id === taskId).at, '2026-12-26T04:04:00.000Z')

  // Settings: set then remove.
  const withSetting = setDefaultPriority(withOps, { priority: 'high' }).state
  withOps = { ...withSetting, pendingOps: applyBusinessDiff(withOps, withSetting, '2026-12-26T04:05:00.000Z') }
  assert.equal(withOps.pendingOps.find((op) => op.target === 'kv:defaultPriority').op, 'set')
  const without = { ...withOps, settings: {}, pendingOps: withOps.pendingOps }
  const removed = { ...without, pendingOps: applyBusinessDiff(withOps, without, '2026-12-26T04:06:00.000Z') }
  assert.equal(removed.pendingOps.find((op) => op.target === 'kv:defaultPriority').op, 'remove')

  // Deleting an archived task creates a delete op.
  const archived = archiveTask(removed, { taskId }, { now: '2026-12-26T04:07:00.000Z' }).state
  const archivedPending = {
    ...archived,
    pendingOps: applyBusinessDiff(removed, archived, '2026-12-26T04:07:00.000Z'),
  }
  const deletedState = applyCommand(archivedPending, 'task:delete-archived', { taskIds: [taskId] }, {}).state
  const deletedPending = {
    ...deletedState,
    pendingOps: applyBusinessDiff(archivedPending, deletedState, '2026-12-26T04:08:00.000Z'),
  }
  assert.equal(deletedPending.pendingOps.find((op) => op.id === taskId).op, 'delete')
})

test('explicit conflict deletions and existing pending ops are preserved by the diff', () => {
  const base = emptyState()
  const withConflictDelete = { ...base, pendingOps: queueDocDelete(base, 'task-1~conflict~x', '2026-12-26T04:00:00.000Z') }
  assert.equal(withConflictDelete.pendingOps[0].op, 'delete')
  const after = applyBusinessDiff(base, withConflictDelete, '2026-12-26T04:01:00.000Z')
  assert.equal(after.length, 1)
  assert.equal(after[0].id, 'task-1~conflict~x')
  assert.equal(removePendingOp(withConflictDelete, withConflictDelete.pendingOps[0]).length, 0)
})

test('full seed covers every live record and only explicitly set settings', () => {
  const c = ctx()
  let state = emptyState()
  state = applyCommand(state, 'list:create', { name: '工作' }, c).state
  state = applyCommand(state, 'task:create', { title: 'A' }, c).state
  state = applyCommand(state, 'list:delete', { listId: state.lists[0].id }, c).state
  state = applyCommand(state, 'report:save', { text: '草稿' }, c).state
  state = applyCommand(state, 'settings:set-project-name', { name: '我的待办' }, c).state
  const ops = fullSeedOps(state, c.now)
  assert.deepEqual(ops.map((op) => `${op.kind}:${op.op}:${op.id || op.key}`).sort(), [
    'kv:set:projectName',
    `doc:put:${state.lists[0].id}`,
    `doc:put:${state.tasks[0].id}`,
    'kv:set:reportDraft',
    'kv:set:reportUpdatedAt',
  ].sort())
})

test('replica reconciliation rebuilds entities, conflict inbox, settings and issues', () => {
  const c = ctx()
  let local = emptyState()
  local = applyCommand(local, 'list:create', { name: '工作' }, c).state
  local = applyCommand(local, 'task:create', { title: '任务 A' }, c).state
  local = applyCommand(local, 'task:create', { title: '任务 B' }, c).state
  const [list] = local.lists
  const [taskA, taskB] = local.tasks
  const conflictId = `${taskA.id}~conflict~abc-def`
  const docs = [
    { id: list.id, payload: listToDoc(list), updated_at: '2026-12-26T04:00:00.000Z' },
    { id: taskB.id, payload: taskToDoc(taskB), updated_at: '2026-12-26T04:00:00.000Z' },
    { id: conflictId, payload: taskToDoc(taskA), updated_at: '2026-12-26T04:01:00.000Z' },
    { id: 'task-bad', payload: { title: 'broken' }, updated_at: '2026-12-26T04:02:00.000Z' },
    { id: 'mystery-1', payload: { hello: true }, updated_at: '2026-12-26T04:03:00.000Z' },
  ]
  const result = reconcileReplica({
    docs,
    kvEntries: {
      defaultPriority: 'low',
      reportDraft: '周报草稿',
      reportUpdatedAt: '2026-12-26T04:04:00.000Z',
      syncCount: '3',
      lastTimerTick: '2026-12-26 12:00:00',
      otherKey: 'left alone',
    },
    now: '2026-12-26T05:00:00.000Z',
  })
  assert.deepEqual(result.lists, [list])
  assert.deepEqual(result.tasks, [taskB])
  assert.equal(result.conflicts.length, 1)
  assert.equal(result.conflicts[0].id, conflictId)
  assert.equal(result.conflicts[0].originalId, taskA.id)
  assert.equal(result.conflicts[0].kind, 'task')
  assert.equal(result.conflicts[0].valid, true)
  assert.equal(result.conflicts[0].at, '2026-12-26T04:01:00.000Z')
  assert.deepEqual(result.settings, {
    defaultPriority: 'low',
    reportDraft: '周报草稿',
    reportUpdatedAt: '2026-12-26T04:04:00.000Z',
  })
  assert.deepEqual(result.issues.map((item) => item.code).sort(), ['invalid_record', 'unknown_record', 'unknown_setting'])
})

test('reconciliation infers doc type only from the prefix before the first hyphen', () => {
  const iso = '2026-12-26T04:00:00.000Z'
  const listDoc = {
    schemaVersion: 1,
    kind: 'list',
    id: 'list-1-task-extra',
    name: '列表',
    order: 1000,
    createdAt: iso,
    updatedAt: iso,
    deletedAt: null,
  }
  const taskDoc = {
    schemaVersion: 1,
    kind: 'task',
    id: 'task-1-list-extra',
    listId: listDoc.id,
    title: '任务',
    priority: 'medium',
    dueDate: '2026-12-26',
    tags: [],
    notes: '',
    progress: 0,
    completed: false,
    suspended: false,
    archived: false,
    archivedAt: null,
    order: 0,
    createdAt: iso,
    updatedAt: iso,
  }
  const result = reconcileReplica({
    docs: [
      { id: listDoc.id, payload: listDoc, updated_at: iso },
      { id: taskDoc.id, payload: taskDoc, updated_at: iso },
      { id: 'taskish-list-1', payload: taskDoc, updated_at: iso },
    ],
    kvEntries: {},
    now: '2026-12-26T05:00:00.000Z',
  })
  assert.equal(result.lists.length, 1)
  assert.equal(result.lists[0].id, listDoc.id)
  assert.equal(result.tasks.length, 1)
  assert.equal(result.tasks[0].id, taskDoc.id)
  assert.deepEqual(result.issues.map((item) => item.code), ['unknown_record'])
})

test('orphan tasks are preserved with an issue, and invalid conflict payloads are marked not valid', () => {
  const c = ctx()
  let state = emptyState()
  state = applyCommand(state, 'list:create', { name: '工作' }, c).state
  state = applyCommand(state, 'task:create', { title: '孤儿' }, c).state
  const task = state.tasks[0]
  const orphanPayload = { ...taskToDoc(task), listId: 'list-missing' }
  const result = reconcileReplica({
    docs: [
      { id: task.id, payload: orphanPayload, updated_at: '2026-12-26T04:00:00.000Z' },
      { id: 'task-2~conflict~x', payload: { bad: true }, updated_at: '' },
    ],
    kvEntries: {},
    now: '2026-12-26T05:00:00.000Z',
  })
  assert.equal(result.tasks.length, 1)
  assert.ok(result.issues.some((item) => item.code === 'orphan_task'))
  assert.equal(result.conflicts[0].valid, false)
  assert.equal(result.conflicts[0].at, '2026-12-26T05:00:00.000Z')
})

test('importing a backup queues DataRoost projection puts/deletes for the replaced data', () => {
  const c = ctx()
  let prev = emptyState()
  prev = applyCommand(prev, 'list:create', { name: '旧列表' }, c).state
  const oldListId = prev.lists[0].id
  prev = applyCommand(prev, 'task:create', { title: '旧任务' }, c).state
  const oldTaskId = prev.tasks[0].id
  prev = applyCommand(prev, 'settings:set-default-priority', { priority: 'high' }, c).state
  prev = applyCommand(prev, 'report:save', { text: '旧草稿' }, c).state
  prev = {
    ...prev,
    conflicts: [{ id: 'task-x~conflict~1', originalId: 'task-x', kind: 'task', payload: {}, valid: true }],
    issues: [{ code: 'unknown_record', message: '保留' }],
  }
  const iso = '2026-12-26T00:00:00.000Z'
  const backup = {
    format: 'ext-work-todo-backup',
    schemaVersion: 1,
    exportedAt: iso,
    app: { name: 'ext-work-todo', version: '1.0.0' },
    data: {
      lists: [{ id: 'list-new', name: '导入列表', order: 0, createdAt: iso, updatedAt: iso, deletedAt: null }],
      tasks: [
        {
          id: 'task-new',
          listId: 'list-new',
          title: '导入任务',
          priority: 'low',
          dueDate: '2026-12-31',
          tags: [],
          notes: '',
          progress: 0,
          completed: false,
          suspended: false,
          archived: false,
          archivedAt: null,
          order: 0,
          createdAt: iso,
          updatedAt: iso,
        },
      ],
      settings: { projectName: '新待办' },
    },
  }
  const out = applyCommand(prev, 'data:import-backup', { backup }, { now: '2026-12-26T01:00:00.000Z' })
  const next = { ...out.state, pendingOps: applyBusinessDiff(prev, out.state, '2026-12-26T01:00:00.000Z') }
  const ops = next.pendingOps.map((op) => `${op.kind}:${op.op}:${op.id || op.key}`).sort()
  assert.deepEqual(ops, [
    `doc:delete:${oldListId}`,
    `doc:delete:${oldTaskId}`,
    'doc:put:list-new',
    'doc:put:task-new',
    'kv:remove:defaultPriority',
    'kv:remove:reportDraft',
    'kv:remove:reportUpdatedAt',
    'kv:set:projectName',
  ])
  assert.deepEqual(next.conflicts, prev.conflicts)
  assert.deepEqual(next.issues, prev.issues)
  assert.deepEqual(next.lists, out.state.lists)
  assert.deepEqual(next.settings, { projectName: '新待办' })
})

test('stats aggregation sums pending and failed counts and requires both collections initialized', () => {
  assert.deepEqual(
    aggregateStats(
      { initialized: true, pendingCount: 2, failedCount: 1, recordCount: 4, tombstoneCount: 3 },
      { initialized: false, pendingCount: 1, failedCount: 0, recordCount: 1, tombstoneCount: 0 },
    ),
    { initialized: false, pendingCount: 3, failedCount: 1, recordCount: 5, tombstoneCount: 3 },
  )
})
