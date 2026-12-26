import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCommand,
  archiveTask,
  archiveToCsv,
  BACKUP_FORMAT,
  BACKUP_SCHEMA_VERSION,
  buildWeeklyReport,
  compareTasks,
  countActiveFilters,
  createDataBackup,
  createList,
  createTask,
  DEFAULT_FILTERS,
  DEFAULT_PROJECT_NAME,
  defaultDueDate,
  effectiveProjectName,
  deleteArchivedTasks,
  deleteList,
  docToList,
  docToTask,
  DOC_ID_PREFIXES,
  DomainError,
  docTypeFromId,
  emptyState,
  filterTasks,
  importConflictAsEntity,
  importDataBackup,
  isConflictRecordId,
  isValidDocId,
  isDefaultFilters,
  listToDoc,
  normalizeFilters,
  normalizeSettingsEntries,
  normalizeTags,
  originalIdFromConflict,
  parseDataBackup,
  progressBand,
  renameList,
  reorderLists,
  reorderTasks,
  restoreTask,
  restoreTasks,
  saveReportDraft,
  setDefaultPriority,
  setProjectName,
  setTaskCompleted,
  setTaskProgress,
  setTaskSuspended,
  taskToDoc,
  updateTask,
} from '../../src/domain.js'

function context(start = '2026-12-21T01:00:00.000Z') {
  let tick = 0
  let id = 0
  return {
    now: start,
    tick(step = 1000) {
      tick += step
      this.now = new Date(Date.parse(start) + tick).toISOString()
      return this.now
    },
    id(prefix) {
      id += 1
      return `${prefix}-test-${id}`
    },
  }
}

function addList(state, name, ctx) {
  return createList(state, { name }, ctx)
}

function addTask(state, listId, title, ctx) {
  return createTask(state, { title, listId }, ctx)
}

test('defaultDueDate is the Friday of the current Monday–Sunday week', () => {
  const local = (y, m, d, h = 12) => new Date(y, m - 1, d, h)
  assert.equal(defaultDueDate(local(2026, 12, 21)), '2026-12-25') // Monday
  assert.equal(defaultDueDate(local(2026, 12, 25)), '2026-12-25') // Friday
  assert.equal(defaultDueDate(local(2026, 12, 26)), '2026-12-25') // Saturday
  assert.equal(defaultDueDate(local(2026, 12, 27)), '2026-12-25') // Sunday
  assert.equal(defaultDueDate(local(2027, 1, 1)), '2027-01-01') // Friday across year boundary
  assert.equal(defaultDueDate(local(2027, 1, 3)), '2027-01-01') // Sunday
})

test('DataRoost doc resource IDs use stable type prefixes separated by one hyphen', () => {
  assert.deepEqual(DOC_ID_PREFIXES, { list: 'list-', task: 'task-' })
  const state = emptyState()
  const firstList = createList(state, { name: '工作' })
  const secondList = createList(firstList.state, { name: '生活' })
  const firstTask = createTask(secondList.state, { title: '任务', listId: firstList.result.listId })

  for (const id of [firstList.result.listId, secondList.result.listId, firstTask.result.taskId]) {
    assert.match(id, /^(list|task)-[0-9a-f-]{36}$/)
  }
  assert.notEqual(firstList.result.listId, secondList.result.listId)
  assert.equal(docTypeFromId(firstList.result.listId), 'list')
  assert.equal(docTypeFromId(firstTask.result.taskId), 'task')
  assert.equal(docTypeFromId('task-1-list-suffix'), 'task')
  assert.equal(docTypeFromId('list-1-task-suffix'), 'list')

  for (const invalid of [
    '550e8400-e29b-41d4-a716-446655440000',
    '42',
    'list',
    'list-',
    'task-',
    'category-1',
    'taskish-list-1',
    '',
    null,
  ]) {
    assert.equal(docTypeFromId(invalid), null)
    assert.equal(isValidDocId(invalid, 'list'), false)
    assert.equal(isValidDocId(invalid, 'task'), false)
  }
  assert.equal(isValidDocId(firstList.result.listId, 'list'), true)
  assert.equal(isValidDocId(firstList.result.listId, 'task'), false)
  assert.equal(isValidDocId('list--leading-hyphen', 'list'), false)

  // Existing IDs stay stable across edits and document projection.
  const updated = updateTask(firstTask.state, {
    taskId: firstTask.result.taskId,
    patch: { title: '改名' },
  })
  assert.equal(updated.state.tasks[0].id, firstTask.result.taskId)
  const doc = taskToDoc(updated.state.tasks[0])
  assert.equal(doc.id, firstTask.result.taskId)
  assert.equal(doc.kind, 'task')
  assert.equal(docTypeFromId(doc.id), doc.kind)
})

test('lists can be created, renamed, reordered and soft-deleted', () => {
  const ctx = context()
  let state = emptyState()
  let out = addList(state, '  工作  ', ctx)
  state = out.state
  const workId = out.result.listId
  ctx.tick()
  out = addList(state, '生活', ctx)
  state = out.state
  const lifeId = out.result.listId
  assert.deepEqual(state.lists.map((l) => [l.name, l.order]), [['工作', 1000], ['生活', 2000]])

  ctx.tick()
  state = renameList(state, { listId: workId, name: '本职工作' }, ctx).state
  assert.equal(state.lists[0].name, '本职工作')

  ctx.tick()
  state = reorderLists(state, { listIds: [lifeId, workId] }, ctx).state
  assert.deepEqual(
    state.lists.slice().sort((a, b) => a.order - b.order).map((l) => l.name),
    ['生活', '本职工作'],
  )
  assert.throws(
    () => reorderLists(state, { listIds: [lifeId] }, ctx),
    (error) => error instanceof DomainError && error.code === 'invalid_reorder',
  )
})

test('deleting a list archives its active tasks, keeps already archived tasks, and keeps list metadata', () => {
  const ctx = context()
  let state = emptyState()
  const out = addList(state, '工作', ctx)
  state = out.state
  const workId = out.result.listId
  state = addList(state, '工作', ctx).state
  const a = addTask(state, workId, 'A', ctx)
  state = a.state
  const b = addTask(state, workId, 'B', ctx)
  state = b.state
  ctx.tick()
  state = archiveTask(state, { taskId: a.result.taskId }, ctx).state
  const archivedAt = state.tasks.find((t) => t.id === a.result.taskId).archivedAt
  ctx.tick(5000)
  const result = deleteList(state, { listId: workId }, ctx)
  state = result.state
  assert.deepEqual(result.result.archivedTaskIds, [b.result.taskId])
  assert.ok(state.lists.find((l) => l.id === workId).deletedAt)
  assert.ok(!state.lists.find((l) => l.id === workId).deletedAt === false)
  assert.equal(state.tasks.find((t) => t.id === b.result.taskId).archived, true)
  assert.equal(state.tasks.find((t) => t.id === a.result.taskId).archivedAt, archivedAt)
  assert.throws(
    () => addTask(state, workId, 'C', ctx),
    (error) => error.code === 'invalid_list',
  )
})

test('creating a task uses the default priority, Friday due date, top order and auto-creates an inbox', () => {
  const ctx = context()
  let state = emptyState()
  state = setDefaultPriority(state, { priority: 'high' }).state
  const first = createTask(state, { title: '  写周报  ' }, ctx)
  state = first.state
  assert.equal(state.lists.length, 1)
  assert.equal(state.lists[0].name, '收件箱')
  const task = state.tasks[0]
  assert.equal(task.title, '写周报')
  assert.equal(task.priority, 'high')
  assert.equal(task.dueDate, '2026-12-25')
  assert.equal(task.listId, state.lists[0].id)
  assert.equal(task.progress, 0)
  assert.equal(task.completed, false)
  assert.equal(task.order, -1)

  ctx.tick()
  const second = createTask(state, { title: '第二个任务', listId: state.lists[0].id }, ctx)
  state = second.state
  const secondTask = state.tasks.find((t) => t.id === second.result.taskId)
  assert.ok(secondTask.order < task.order)
  assert.equal(secondTask.priority, 'high')
  assert.equal(state.lists.length, 1)
})

test('task fields can be edited and moving to another list places the task first there', () => {
  const ctx = context()
  let state = emptyState()
  const out = addList(state, '工作', ctx)
  state = out.state
  const workId = out.result.listId
  state = addList(state, '生活', ctx).state
  const lifeId = state.lists.find((l) => l.name === '生活').id
  const created = addTask(state, workId, '旧标题', ctx)
  state = created.state
  const taskId = created.result.taskId
  ctx.tick()
  state = updateTask(
    state,
    {
      taskId,
      patch: {
        title: '新标题',
        listId: lifeId,
        priority: 'low',
        dueDate: '2027-01-08',
        tags: ['#家庭', '周末', '家庭'],
        notes: '买花\n买咖啡',
        progress: 60,
      },
    },
    ctx,
  ).state
  const task = state.tasks[0]
  assert.equal(task.title, '新标题')
  assert.equal(task.listId, lifeId)
  assert.equal(task.priority, 'low')
  assert.equal(task.dueDate, '2027-01-08')
  assert.deepEqual(task.tags, ['家庭', '周末'])
  assert.equal(task.notes, '买花\n买咖啡')
  assert.equal(task.progress, 60)
  assert.equal(task.completed, false)
  assert.equal(task.order, -1)
  assert.throws(
    () => updateTask(state, { taskId, patch: { title: '   ' } }, ctx),
    (error) => error.code === 'invalid_title',
  )
  assert.throws(
    () => updateTask(state, { taskId, patch: { dueDate: '2026-02-30' } }, ctx),
    (error) => error.code === 'invalid_due_date',
  )
})

test('progress and completion stay in sync in both directions', () => {
  const ctx = context()
  let state = emptyState()
  const created = createTask(state, { title: '联动' }, ctx)
  state = created.state
  const taskId = created.result.taskId

  state = setTaskProgress(state, { taskId, progress: 100 }, ctx).state
  assert.equal(state.tasks[0].progress, 100)
  assert.equal(state.tasks[0].completed, true)

  state = setTaskProgress(state, { taskId, progress: 70 }, ctx).state
  assert.equal(state.tasks[0].progress, 70)
  assert.equal(state.tasks[0].completed, false)

  state = setTaskCompleted(state, { taskId, completed: true }, ctx).state
  assert.equal(state.tasks[0].progress, 100)
  assert.equal(state.tasks[0].completed, true)

  state = setTaskCompleted(state, { taskId, completed: false }, ctx).state
  assert.equal(state.tasks[0].progress, 0)
  assert.equal(state.tasks[0].completed, false)

  assert.throws(
    () => setTaskProgress(state, { taskId, progress: 101 }, ctx),
    (error) => error.code === 'invalid_progress',
  )
  assert.throws(
    () => setTaskProgress(state, { taskId, progress: 10.5 }, ctx),
    (error) => error.code === 'invalid_progress',
  )
})

test('progress color bands cover zero, low, mid, high and done ranges', () => {
  assert.equal(progressBand(0), 'zero')
  assert.equal(progressBand(-5), 'zero')
  assert.equal(progressBand('abc'), 'zero')
  assert.equal(progressBand(1), 'low')
  assert.equal(progressBand(30), 'low')
  assert.equal(progressBand(31), 'mid')
  assert.equal(progressBand(70), 'mid')
  assert.equal(progressBand(71), 'high')
  assert.equal(progressBand(99), 'high')
  assert.equal(progressBand(100), 'done')
  assert.equal(progressBand(120), 'done')
  assert.equal(progressBand('65'), 'mid')
})

test('default task comparator follows completion, suspension, manual order, priority, then updatedAt', () => {
  const base = {
    id: 'task-a',
    listId: 'list-1',
    archived: false,
    updatedAt: '2026-12-21T00:00:00.000Z',
    order: 0,
  }
  const make = (overrides) => ({ ...base, ...overrides })
  const sorted = [
    make({ id: 'done', completed: true, suspended: false, priority: 'high', order: -100 }),
    make({ id: 'suspended', completed: false, suspended: true, priority: 'high', order: -99 }),
    make({ id: 'low', completed: false, suspended: false, priority: 'low', order: 1 }),
    make({ id: 'medium', completed: false, suspended: false, priority: 'medium', order: 1 }),
    make({ id: 'high-old', completed: false, suspended: false, priority: 'high', order: 1 }),
    make({ id: 'high-new', completed: false, suspended: false, priority: 'high', order: 1, updatedAt: '2026-12-22T00:00:00.000Z' }),
    make({ id: 'manual-first', completed: false, suspended: false, priority: 'low', order: 0 }),
  ].sort(compareTasks)
  assert.deepEqual(sorted.map((t) => t.id), [
    'manual-first',
    'high-new',
    'high-old',
    'medium',
    'low',
    'suspended',
    'done',
  ])
})

test('reordering tasks works inside a group, keeps hidden tasks in place, and rejects cross-group drops', () => {
  const ctx = context()
  let state = emptyState()
  const created = createTask(state, { title: 'A' }, ctx)
  state = created.state
  const listId = created.result.listId
  const tasks = [created.result.taskId]
  for (const title of ['B', 'C', 'D']) {
    ctx.tick()
    const next = addTask(state, listId, title, ctx)
    state = next.state
    tasks.push(next.result.taskId)
  }
  // Creation order is newest first: D, C, B, A.
  const ids = () => state.tasks.slice().sort(compareTasks).map((t) => t.title)
  assert.deepEqual(ids(), ['D', 'C', 'B', 'A'])

  // Move A before D; B and C stay in their relative order.
  ctx.tick()
  state = reorderTasks(state, { taskId: tasks[0], targetId: tasks[3], position: 'before' }, ctx).state
  assert.deepEqual(ids(), ['A', 'D', 'C', 'B'])

  ctx.tick()
  state = reorderTasks(state, { taskId: tasks[2], targetId: tasks[1], position: 'after' }, ctx).state
  assert.deepEqual(ids(), ['A', 'D', 'B', 'C'])

  ctx.tick()
  state = setTaskSuspended(state, { taskId: tasks[0], suspended: true }, ctx).state
  assert.deepEqual(ids(), ['D', 'B', 'C', 'A'])
  assert.throws(
    () => reorderTasks(state, { taskId: tasks[0], targetId: tasks[1], position: 'before' }, ctx),
    (error) => error.code === 'invalid_reorder_group',
  )
})

test('suspend state moves a task after unsuspended tasks and can be reverted', () => {
  const ctx = context()
  let state = emptyState()
  const a = addTask(state, undefined, 'A', ctx)
  state = a.state
  ctx.tick()
  const b = addTask(state, a.result.listId, 'B', ctx)
  state = b.state
  assert.deepEqual(state.tasks.slice().sort(compareTasks).map((t) => t.title), ['B', 'A'])
  state = setTaskSuspended(state, { taskId: a.result.taskId, suspended: true }, ctx).state
  assert.deepEqual(state.tasks.slice().sort(compareTasks).map((t) => t.title), ['B', 'A'])
  state = setTaskSuspended(state, { taskId: b.result.taskId, suspended: true }, ctx).state
  assert.deepEqual(state.tasks.slice().sort(compareTasks).map((t) => t.title), ['B', 'A'])
  state = setTaskSuspended(state, { taskId: a.result.taskId, suspended: false }, ctx).state
  assert.deepEqual(state.tasks.slice().sort(compareTasks).map((t) => t.title), ['A', 'B'])
})

test('archiving and restoring handles active lists, deleted lists, explicit targets and batches', () => {
  const ctx = context()
  let state = emptyState()
  const out = addList(state, '工作', ctx)
  state = out.state
  const workId = out.result.listId
  state = addList(state, '生活', ctx).state
  const lifeId = state.lists.find((l) => l.name === '生活').id
  let created = addTask(state, workId, 'A', ctx)
  state = created.state
  const a = created.result.taskId
  ctx.tick()
  created = addTask(state, workId, 'B', ctx)
  state = created.state
  const b = created.result.taskId
  ctx.tick()
  created = addTask(state, lifeId, 'C', ctx)
  state = created.state
  const c = created.result.taskId

  // Archive two tasks, then restore one normally.
  state = archiveTask(state, { taskId: a }, ctx).state
  state = archiveTask(state, { taskId: b }, ctx).state
  state = restoreTask(state, { taskId: a }, ctx).state
  assert.equal(state.tasks.find((t) => t.id === a).archived, false)
  assert.equal(state.tasks.find((t) => t.id === b).archived, true)

  // Delete the work list; b was archived and keeps its list, a is archived by deletion.
  state = deleteList(state, { listId: workId }, ctx).state
  assert.equal(state.tasks.find((t) => t.id === b).archived, true)
  assert.equal(state.tasks.find((t) => t.id === a).archived, true)
  assert.equal(state.tasks.find((t) => t.id === c).archived, false)
  state = archiveTask(state, { taskId: c }, ctx).state

  // Restoring b with its deleted original list falls back to the first active list ("生活").
  state = restoreTask(state, { taskId: b }, ctx).state
  const restoredB = state.tasks.find((t) => t.id === b)
  assert.equal(restoredB.archived, false)
  assert.equal(restoredB.listId, lifeId)

  // Explicit target for batch restore.
  ctx.tick()
  state = restoreTasks(state, { taskIds: [a, c], targetListId: lifeId }, ctx).state
  assert.ok([a, c].every((id) => !state.tasks.find((t) => t.id === id).archived))
  assert.ok([a, c].every((id) => state.tasks.find((t) => t.id === id).listId === lifeId))

  // With no active lists left, restoring creates an inbox automatically.
  state = deleteList(state, { listId: lifeId }, ctx).state
  ctx.tick()
  state = restoreTask(state, { taskId: a }, ctx).state
  const fallback = state.lists.find((l) => l.id === state.tasks.find((t) => t.id === a).listId)
  assert.equal(fallback.name, '收件箱')
  assert.equal(fallback.deletedAt, null)
})

test('only archived tasks can be permanently deleted', () => {
  const ctx = context()
  let state = emptyState()
  const created = createTask(state, { title: '删除我' }, ctx)
  state = created.state
  const id = created.result.taskId
  assert.throws(
    () => deleteArchivedTasks(state, { taskIds: [id] }),
    (error) => error.code === 'task_not_archived',
  )
  state = archiveTask(state, { taskId: id }, ctx).state
  const out = deleteArchivedTasks(state, { taskIds: [id] })
  assert.equal(out.result.deletedCount, 1)
  assert.equal(out.state.tasks.length, 0)
  assert.throws(
    () => deleteArchivedTasks(state, { taskIds: ['task-missing'] }),
    (error) => error.code === 'task_not_found',
  )
})

test('archived tasks are read-only for progress, completion, suspension and reorder', () => {
  const ctx = context()
  let state = emptyState()
  const a = addTask(state, undefined, 'A', ctx)
  state = archiveTask(a.state, { taskId: a.result.taskId }, ctx).state
  for (const fn of [
    () => setTaskProgress(state, { taskId: a.result.taskId, progress: 50 }, ctx),
    () => setTaskCompleted(state, { taskId: a.result.taskId, completed: true }, ctx),
    () => setTaskSuspended(state, { taskId: a.result.taskId, suspended: true }, ctx),
    () => updateTask(state, { taskId: a.result.taskId, patch: { listId: a.result.listId } }, ctx),
  ]) {
    assert.throws(fn, (error) => error.code === 'task_archived')
  }
  state = updateTask(state, { taskId: a.result.taskId, patch: { title: '归档后改名', priority: 'high', notes: 'n' } }, ctx).state
  assert.equal(state.tasks[0].title, '归档后改名')
})

test('filters combine with AND, default to unarchived, and support tag intersection', () => {
  const ctx = context()
  let state = emptyState()
  const out = addList(state, '工作', ctx)
  state = out.state
  const listId = out.result.listId
  let created = createTask(state, { title: '写同步方案', listId }, ctx)
  state = created.state
  const a = created.result.taskId
  state = updateTask(state, { taskId: a, patch: { priority: 'high', tags: ['sync', 'docs'], notes: '涉及 DataRoost 冲突' } }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '买咖啡', listId }, ctx)
  state = created.state
  const b = created.result.taskId
  state = updateTask(state, { taskId: b, patch: { tags: ['life'], notes: '周末' } }, ctx).state
  state = setTaskCompleted(state, { taskId: b, completed: true }, ctx).state
  state = setTaskSuspended(state, { taskId: b, suspended: true }, ctx).state
  state = archiveTask(state, { taskId: a }, ctx).state

  assert.equal(filterTasks(state.tasks).length, 1) // default active
  assert.equal(filterTasks(state.tasks, { archive: 'all' }).length, 2)
  assert.equal(filterTasks(state.tasks, { archive: 'archived' })[0].id, a)
  assert.equal(filterTasks(state.tasks, { archive: 'all', query: 'dataroost' })[0].id, a)
  assert.equal(filterTasks(state.tasks, { archive: 'all', query: '咖啡' })[0].id, b)
  assert.equal(filterTasks(state.tasks, { archive: 'all', tags: ['sync', 'docs'] })[0].id, a)
  assert.equal(filterTasks(state.tasks, { archive: 'all', tags: ['sync', 'life'] }).length, 0)
  assert.equal(filterTasks(state.tasks, { archive: 'all', completion: 'completed' })[0].id, b)
  assert.equal(filterTasks(state.tasks, { archive: 'all', suspension: 'suspended' })[0].id, b)
  assert.equal(filterTasks(state.tasks, { archive: 'all', priority: 'high' })[0].id, a)
  assert.equal(filterTasks(state.tasks, { archive: 'active', priority: 'high' }).length, 0)

  assert.equal(isDefaultFilters(DEFAULT_FILTERS), true)
  assert.equal(isDefaultFilters({ query: 'x' }), false)
  assert.equal(isDefaultFilters({ archive: 'all' }), false)
  assert.equal(countActiveFilters({ priority: 'high', completion: 'completed', archive: 'all', suspension: 'active', tags: ['a'] }), 5)
  assert.deepEqual(normalizeFilters({ priority: 'bad', archive: 'bad' }), {
    query: '',
    priority: 'all',
    completion: 'all',
    archive: 'active',
    suspension: 'all',
    tags: [],
  })
})

test('weekly report groups by active list, includes completed tasks, and excludes archived and suspended tasks', () => {
  const ctx = context()
  let state = emptyState()
  const initial = addList(state, '工作', ctx)
  state = initial.state
  const workId = initial.result.listId
  state = addList(state, '生活', ctx).state
  const lifeId = state.lists.find((l) => l.name === '生活').id
  state = addList(state, '空列表', ctx).state

  let created = createTask(state, { title: '整理同步方案', listId: workId }, ctx)
  state = created.state
  const a = created.result.taskId
  state = setTaskProgress(state, { taskId: a, progress: 60 }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '完成周报', listId: workId }, ctx)
  state = created.state
  const b = created.result.taskId
  state = setTaskCompleted(state, { taskId: b, completed: true }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '挂起的任务', listId: workId }, ctx)
  state = created.state
  const c = created.result.taskId
  state = setTaskSuspended(state, { taskId: c, suspended: true }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '要归档的任务', listId: workId }, ctx)
  state = created.state
  const d = created.result.taskId
  state = archiveTask(state, { taskId: d }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '买花', listId: lifeId }, ctx)
  state = created.state
  const e = created.result.taskId
  state = setTaskProgress(state, { taskId: e, progress: 20 }, ctx).state

  const report = buildWeeklyReport(state)
  assert.equal(
    report,
    [
      '本周工作：',
      '1、工作',
      '  （1）整理同步方案 (60%)',
      '  （2）完成周报 (100%)',
      '2、生活',
      '  （1）买花 (20%)',
    ].join('\n'),
  )
  assert.ok(!report.includes('挂起的任务'))
  assert.ok(!report.includes('要归档的任务'))
  assert.ok(!report.includes('空列表'))
  assert.ok(!report.includes('##'))
  assert.ok(report.split('\n').every((line) => !/^\s*[-*]\s/.test(line)))

  const empty = buildWeeklyReport({ lists: [], tasks: [] })
  assert.equal(empty, '本周工作：\n（暂无未归档、未挂起的任务）')
})

test('popup display name defaults to 工作待办, is configurable, validated, and normalized', () => {
  assert.equal(DEFAULT_PROJECT_NAME, '工作待办')
  assert.equal(effectiveProjectName({}), '工作待办')
  assert.equal(effectiveProjectName(undefined), '工作待办')
  assert.equal(effectiveProjectName({ projectName: '   ' }), '工作待办')
  assert.equal(effectiveProjectName({ projectName: 'x'.repeat(41) }), '工作待办')
  assert.equal(effectiveProjectName({ projectName: '  我的   工作台  ' }), '我的 工作台')

  let state = emptyState()
  state = setProjectName(state, { name: '  我的   工作台  ' }).state
  assert.equal(state.settings.projectName, '我的 工作台')
  assert.equal(effectiveProjectName(state.settings), '我的 工作台')
  assert.throws(() => setProjectName(state, { name: '   ' }), (error) => error.code === 'invalid_project_name')
  assert.throws(() => setProjectName(state, { name: 'x'.repeat(41) }), (error) => error.code === 'invalid_project_name')
  assert.throws(() => setProjectName(state, { name: 123 }), (error) => error.code === 'invalid_project_name')

  const { settings } = normalizeSettingsEntries([
    ['projectName', '  项目   看板 '],
    ['defaultPriority', 'high'],
  ])
  assert.deepEqual(settings, { defaultPriority: 'high', projectName: '项目 看板' })
  const invalid = normalizeSettingsEntries([['projectName', '  ']])
  assert.deepEqual(invalid.settings, {})
})

test('report drafts, default priority setting, and normalization are persisted only when set', () => {
  const ctx = context('2026-12-26T02:00:00.000Z')
  let state = emptyState()
  assert.deepEqual(state.settings, {})
  state = setDefaultPriority(state, { priority: 'low' }).state
  assert.deepEqual(state.settings, { defaultPriority: 'low' })
  state = saveReportDraft(state, { text: '自定义周报' }, ctx).state
  assert.equal(state.settings.reportDraft, '自定义周报')
  assert.equal(state.settings.reportUpdatedAt, ctx.now)
  assert.throws(() => setDefaultPriority(state, { priority: 'urgent' }), (error) => error.code === 'invalid_priority')
  assert.throws(() => saveReportDraft(state, { text: 1 }, ctx), (error) => error.code === 'invalid_report')
})

test('CSV export escapes fields, guards formulas, and respects archive filters', () => {
  const ctx = context()
  let state = emptyState()
  const out = addList(state, '工作, "重点"', ctx)
  state = out.state
  const workId = out.result.listId
  let created = createTask(state, { title: '=SUM(A1:A2)', listId: workId }, ctx)
  state = created.state
  const a = created.result.taskId
  state = updateTask(state, { taskId: a, patch: { notes: '第一行\n第二行, 含"引号"', tags: ['x', 'y'] } }, ctx).state
  ctx.tick()
  created = createTask(state, { title: '普通任务', listId: workId }, ctx)
  state = created.state
  state = updateTask(state, { taskId: created.result.taskId, patch: { notes: '+cmd' } }, ctx).state
  state = archiveTask(state, { taskId: a }, ctx).state
  state = archiveTask(state, { taskId: created.result.taskId }, ctx).state

  const csv = archiveToCsv(state)
  assert.ok(csv.startsWith('\uFEFF标题,所属列表,优先级,截止日期,进度(%),标签,备注,挂起,创建时间,更新时间,归档时间\r\n'))
  assert.ok(csv.includes("'=SUM(A1:A2)"))
  assert.ok(csv.includes('"工作, ""重点"""'))
  assert.ok(csv.includes('第一行\n第二行, 含""引号""'))
  assert.ok(csv.includes("'cmd") === false) // the guarded cell is "+cmd" -> "'+cmd"
  assert.ok(csv.includes("'+cmd"))
  assert.ok(csv.includes('x; y'))

  const filtered = archiveToCsv(state, { query: '普通' })
  const dataLines = filtered.trim().split('\r\n').slice(1)
  assert.equal(dataLines.length, 1)
  // The notes contain a newline, so count rows by checking titles instead.
  assert.ok(filtered.includes('普通任务'))
  assert.ok(!filtered.includes('SUM'))
})

test('sync document mapping round-trips and rejects invalid records', () => {
  const ctx = context()
  let state = emptyState()
  const listOut = addList(state, '工作', ctx)
  state = listOut.state
  const created = addTask(state, listOut.result.listId, '任务', ctx)
  state = created.state
  const list = state.lists[0]
  const task = state.tasks[0]
  assert.deepEqual(docToList(listToDoc(list), list.id), list)
  assert.deepEqual(docToTask(taskToDoc(task), task.id), task)

  assert.equal(docToTask({ ...taskToDoc(task), progress: 100, completed: false }, task.id), null)
  assert.equal(docToTask({ ...taskToDoc(task), schemaVersion: 2 }, task.id), null)
  assert.equal(docToList({ ...listToDoc(list), id: 'list-other' }, list.id), null)
  assert.equal(docToList({ ...listToDoc(list), name: '' }, list.id), null)
  assert.ok(isConflictRecordId(`${task.id}~conflict~abc-123`))
  assert.equal(originalIdFromConflict(`${task.id}~conflict~abc-123`), task.id)
  assert.equal(originalIdFromConflict(task.id), task.id)
})

test('conflict copies can be imported as active tasks or lists without touching the original', () => {
  const ctx = context()
  let state = emptyState()
  const initial = addList(state, '工作', ctx)
  state = initial.state
  const workId = initial.result.listId
  const created = addTask(state, workId, '本地版本', ctx)
  state = created.state
  const original = state.tasks[0]
  state = { ...state, tasks: [] }
  const conflictId = `${original.id}~conflict~abc-123`
  state = {
    ...state,
    conflicts: [
      { id: conflictId, originalId: original.id, kind: 'task', payload: taskToDoc(original) },
    ],
  }
  const imported = importConflictAsEntity(state, { conflictId }, ctx)
  state = imported.state
  assert.equal(imported.result.kind, 'task')
  assert.equal(state.conflicts.length, 0)
  assert.equal(state.tasks.length, 1)
  assert.notEqual(state.tasks[0].id, original.id)
  assert.equal(state.tasks[0].title, '本地版本')
  assert.equal(state.tasks[0].listId, workId)
  assert.equal(state.tasks[0].archived, false)

  const list = state.lists[0]
  const listConflictId = `${list.id}~conflict~def-456`
  state = {
    ...state,
    lists: state.lists.map((item) => ({ ...item, deletedAt: '2026-12-21T05:00:00.000Z' })),
    conflicts: [
      { id: listConflictId, originalId: list.id, kind: 'list', payload: listToDoc({ ...list, deletedAt: null }) },
    ],
  }
  const importedList = importConflictAsEntity(state, { conflictId: listConflictId }, ctx)
  state = importedList.state
  const newList = state.lists.find((item) => item.id === importedList.result.id)
  assert.equal(newList.name, '工作')
  assert.equal(newList.deletedAt, null)
  assert.equal(state.conflicts.length, 0)

  state = {
    ...state,
    conflicts: [{ id: 'task-x~conflict~bad', originalId: 'task-x', kind: 'task', payload: { broken: true } }],
  }
  assert.throws(
    () => importConflictAsEntity(state, { conflictId: 'task-x~conflict~bad' }, ctx),
    (error) => error.code === 'conflict_invalid',
  )
})

test('settings entries are normalized and unknown keys are reported separately', () => {
  const entries = [
    ['defaultPriority', 'high'],
    ['reportDraft', '文本'],
    ['reportUpdatedAt', '2026-12-26T00:00:00.000Z'],
    ['syncCount', '12'],
    ['lastTimerTick', '2026-12-26 19:52:08'],
    ['defaultPriority', 'bad'],
    ['other', 'value'],
    ['reportDraft', 123],
  ]
  const { settings, unknown } = normalizeSettingsEntries(entries)
  assert.deepEqual(settings, {
    defaultPriority: 'high',
    reportDraft: '文本',
    reportUpdatedAt: '2026-12-26T00:00:00.000Z',
  })
  assert.deepEqual(unknown, ['other'])
  assert.deepEqual(normalizeTags('a, b，A,, #c'), ['a', 'b', 'c'])
})

test('JSON backup exports only business data and round-trips through parseDataBackup', () => {
  const ctx = context('2026-12-26T08:00:00.000Z')
  let state = emptyState()
  let out = addList(state, '工作', ctx)
  state = out.state
  const workId = out.result.listId
  out = addList(state, '已删除列表', ctx)
  state = out.state
  const deletedListId = out.result.listId
  out = addTask(state, workId, '任务 A', ctx)
  state = out.state
  const taskA = out.result.taskId
  ctx.tick()
  state = updateTask(
    state,
    { taskId: taskA, patch: { priority: 'high', tags: ['x', 'y'], notes: '备注', progress: 45 } },
    ctx,
  ).state
  ctx.tick()
  out = addTask(state, workId, '已归档任务', ctx)
  state = out.state
  const taskB = out.result.taskId
  ctx.tick()
  state = archiveTask(state, { taskId: taskB }, ctx).state
  ctx.tick()
  out = addTask(state, workId, '完成任务', ctx)
  state = out.state
  const taskC = out.result.taskId
  state = setTaskCompleted(state, { taskId: taskC, completed: true }, ctx).state
  ctx.tick()
  state = deleteList(state, { listId: deletedListId }, ctx).state
  state = applyCommand(state, 'settings:set-default-priority', { priority: 'high' }, ctx).state
  state = applyCommand(state, 'settings:set-project-name', { name: '我的 待办' }, ctx).state
  ctx.tick()
  state = applyCommand(state, 'report:save', { text: '周报\n草稿' }, ctx).state

  const withInternals = {
    ...state,
    pendingOps: [{ target: 'doc:task-x', kind: 'doc', id: 'task-x', op: 'put' }],
    conflicts: [{ id: 'task-x~conflict~1', originalId: 'task-x', kind: 'task', payload: {}, valid: true }],
    issues: [{ code: 'unknown_record', message: 'x' }],
    secret: 'should-not-export',
  }
  const backup = createDataBackup(withInternals, {
    appVersion: '1.2.3',
    exportedAt: '2026-12-26T09:00:00.000Z',
  })
  assert.equal(backup.format, BACKUP_FORMAT)
  assert.equal(backup.schemaVersion, BACKUP_SCHEMA_VERSION)
  assert.equal(backup.exportedAt, '2026-12-26T09:00:00.000Z')
  assert.deepEqual(backup.app, { name: 'Work Todo', version: '1.2.3' })
  assert.deepEqual(backup.data.lists, state.lists)
  assert.deepEqual(backup.data.tasks, state.tasks)
  assert.deepEqual(backup.data.settings, state.settings)

  const serialized = JSON.stringify(backup)
  for (const forbidden of ['pendingOps', 'conflicts', 'issues', 'secret', 'dataroost', 'token']) {
    assert.equal(serialized.includes(forbidden), false, `${forbidden} must not be exported`)
  }
  assert.deepEqual(parseDataBackup(serialized), {
    lists: state.lists,
    tasks: state.tasks,
    settings: state.settings,
  })
  assert.deepEqual(parseDataBackup(backup), parseDataBackup(serialized))
})

test('importing a backup replaces lists, tasks and settings while preserving sync metadata', () => {
  const ctx = context()
  let state = emptyState()
  const oldList = addList(state, '旧列表', ctx)
  state = oldList.state
  state = addTask(state, oldList.result.listId, '旧任务', ctx).state
  state = {
    ...state,
    pendingOps: [{ target: 'doc:task-old', kind: 'doc', id: 'task-old', op: 'put' }],
    conflicts: [{ id: 'task-x~conflict~1', originalId: 'task-x', kind: 'task', payload: {}, valid: true }],
    issues: [{ code: 'unknown_record', message: '保留' }],
  }
  const iso = '2026-12-26T00:00:00.000Z'
  const backup = {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: iso,
    app: { name: 'ext-work-todo', version: '1.0.0' },
    data: {
      lists: [
        { id: 'list-imported', name: '导入列表', order: 1000, createdAt: iso, updatedAt: iso, deletedAt: null },
      ],
      tasks: [
        {
          id: 'task-imported',
          listId: 'list-imported',
          title: '导入任务',
          priority: 'low',
          dueDate: '2026-12-31',
          tags: ['导入'],
          notes: '来自备份',
          progress: 100,
          completed: true,
          suspended: false,
          archived: false,
          archivedAt: null,
          order: -1,
          createdAt: iso,
          updatedAt: iso,
        },
      ],
      settings: { defaultPriority: 'low', projectName: '导入后的待办' },
    },
  }
  const imported = applyCommand(state, 'data:import-backup', { backup }, ctx)
  assert.deepEqual(imported.result, { listCount: 1, taskCount: 1, archivedTaskCount: 0, settingCount: 2 })
  assert.deepEqual(imported.state.lists, backup.data.lists)
  assert.deepEqual(imported.state.tasks, backup.data.tasks)
  assert.deepEqual(imported.state.settings, backup.data.settings)
  assert.deepEqual(imported.state.pendingOps, state.pendingOps)
  assert.deepEqual(imported.state.conflicts, state.conflicts)
  assert.deepEqual(imported.state.issues, state.issues)
  // Pure import: the previous state is untouched.
  assert.equal(state.lists[0].name, '旧列表')
  assert.equal(importDataBackup(state, { backup }).state.lists[0].id, 'list-imported')
})

test('invalid backup files are rejected with clear invalid_backup errors', () => {
  const iso = '2026-12-26T00:00:00.000Z'
  const fixture = () => ({
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: iso,
    app: { name: 'ext-work-todo', version: '1.0.0' },
    data: {
      lists: [{ id: 'list-1', name: '列表', order: 0, createdAt: iso, updatedAt: iso, deletedAt: null }],
      tasks: [
        {
          id: 'task-1',
          listId: 'list-1',
          title: '任务',
          priority: 'medium',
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
      settings: {},
    },
  })
  const isBackupError = (pattern) => (error) =>
    error instanceof DomainError && error.code === 'invalid_backup' && pattern.test(error.message)

  assert.throws(() => parseDataBackup('{bad json'), isBackupError(/JSON 解析失败/))
  assert.throws(() => parseDataBackup([]), isBackupError(/JSON 对象/))
  assert.throws(() => parseDataBackup({ ...fixture(), format: 'other' }), isBackupError(/format/))
  assert.throws(() => parseDataBackup({ ...fixture(), schemaVersion: 2 }), isBackupError(/不支持的备份版本/))
  assert.throws(() => parseDataBackup({ ...fixture(), data: null }), isBackupError(/缺少 data/))

  const duplicatedList = fixture()
  duplicatedList.data.lists.push({ ...duplicatedList.data.lists[0] })
  assert.throws(() => parseDataBackup(duplicatedList), isBackupError(/列表 ID 重复/))

  const duplicatedTask = fixture()
  duplicatedTask.data.tasks.push({ ...duplicatedTask.data.tasks[0] })
  assert.throws(() => parseDataBackup(duplicatedTask), isBackupError(/任务 ID 重复/))

  const unknownList = fixture()
  unknownList.data.tasks[0].listId = 'list-missing'
  assert.throws(() => parseDataBackup(unknownList), isBackupError(/不存在的列表/))

  const mismatch = fixture()
  mismatch.data.tasks[0].progress = 55
  mismatch.data.tasks[0].completed = true
  assert.throws(() => parseDataBackup(mismatch), isBackupError(/completed 与 progress 不一致/))

  const archivedWithoutTime = fixture()
  archivedWithoutTime.data.tasks[0].archived = true
  assert.throws(() => parseDataBackup(archivedWithoutTime), isBackupError(/缺少 archivedAt/))

  const unknownSetting = fixture()
  unknownSetting.data.settings.unknownKey = 'x'
  assert.throws(() => parseDataBackup(unknownSetting), isBackupError(/不支持的键/))

  const emptyProjectName = fixture()
  emptyProjectName.data.settings.projectName = '   '
  assert.throws(() => parseDataBackup(emptyProjectName), isBackupError(/projectName/))

  const badList = fixture()
  badList.data.lists[0].name = '   '
  assert.throws(() => parseDataBackup(badList), isBackupError(/列表 list-1/))

  const bareListId = fixture()
  bareListId.data.lists[0].id = '550e8400-e29b-41d4-a716-446655440000'
  assert.throws(() => parseDataBackup(bareListId), isBackupError(/列表的 id 无效/))

  const wrongListPrefix = fixture()
  wrongListPrefix.data.lists[0].id = 'task-1'
  assert.throws(() => parseDataBackup(wrongListPrefix), isBackupError(/列表的 id 无效/))

  const bareTaskId = fixture()
  bareTaskId.data.tasks[0].id = '550e8400-e29b-41d4-a716-446655440000'
  assert.throws(() => parseDataBackup(bareTaskId), isBackupError(/任务的 id 无效/))

  const wrongTaskPrefix = fixture()
  wrongTaskPrefix.data.tasks[0].id = 'list-2'
  assert.throws(() => parseDataBackup(wrongTaskPrefix), isBackupError(/任务的 id 无效/))

  const leadingHyphenSuffix = fixture()
  leadingHyphenSuffix.data.lists[0].id = 'list--bad'
  assert.throws(() => parseDataBackup(leadingHyphenSuffix), isBackupError(/列表的 id 无效/))

  assert.throws(
    () => applyCommand(emptyState(), 'data:import-backup', { backup: { format: 'wrong' } }),
    (error) => error.code === 'invalid_backup',
  )
})

test('state helpers do not mutate the previous state', () => {
  const ctx = context()
  const initial = emptyState()
  const withList = renameList(addList(initial, 'A', ctx).state, { listId: 'list-test-1', name: 'B' }, ctx).state
  assert.equal(initial.lists.length, 0)
  assert.equal(withList.lists[0].name, 'B')
})
