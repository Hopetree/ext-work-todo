#!/usr/bin/env node
/**
 * Real DataRoost integration verification.
 *
 * Requirements:
 *   DR_TOKEN_FILE=/absolute/path/to/token  (a one-line dr_... token)
 * Optional:
 *   DR_BASE_URL=http://127.0.0.1:8654
 *   DR_DATA_COLLECTION=ext-work-todo.data
 *   DR_SETTINGS_COLLECTION=ext-work-todo.settings
 *   DR_KEEP_SERVER=1       do not clean the test collections at the end
 *
 * WARNING: this script deletes records in the two configured test collections.
 * Never point it at collections containing real data.
 *
 * Modes:
 *   node tests/sync/run.mjs              full suite
 *   node tests/sync/run.mjs --auth-only  expects the token to be revoked/invalid and checks auth_error
 */
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient, createSyncedStorage } from '../../vendor/dataroost-sync.esm.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const tokenFile = process.env.DR_TOKEN_FILE
const baseUrl = process.env.DR_BASE_URL || 'http://127.0.0.1:8654'
const dataName = process.env.DR_DATA_COLLECTION || 'ext-work-todo.data'
const settingsName = process.env.DR_SETTINGS_COLLECTION || 'ext-work-todo.settings'
const keepServer = process.env.DR_KEEP_SERVER === '1'
const authOnly = process.argv.includes('--auth-only')

if (!tokenFile) {
  console.error('DR_TOKEN_FILE is required (path to a file containing a DataRoost dr_... token)')
  process.exit(2)
}
const token = fs.readFileSync(tokenFile, 'utf8').trim()
if (!/^dr_[A-Za-z0-9_-]+$/.test(token)) {
  console.error('DR_TOKEN_FILE does not contain a valid dr_... token')
  process.exit(2)
}

const results = []
const profileDirs = new Set()
const liveContexts = new Set()
let stepNumber = 0

function step(name) {
  stepNumber += 1
  console.log(`\n[${stepNumber}] ${name}`)
}

function pass(name, evidence) {
  results.push({ name, evidence })
  console.log(`  PASS ${name}${evidence ? ` — ${evidence}` : ''}`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* -------------------------------------------------------------------------- */
/* Direct SDK helpers used only to seed/inspect the dedicated test collections */
/* -------------------------------------------------------------------------- */

function memoryAdapter(name) {
  let state = null
  return {
    name,
    async read() {
      return state
    },
    async write(value) {
      state = value
    },
  }
}

async function serverDataCollection(tag) {
  const client = await createClient({
    baseUrl,
    token,
    storage: memoryAdapter(`sync-test-${tag}-data-${Date.now()}-${Math.random()}`),
    collections: { [dataName]: 'doc' },
    maxRetries: 1,
    retryBaseDelayMs: 300,
  })
  const data = client.collection(dataName)
  await data.initialize()
  return data
}

async function serverSettingsStore(tag) {
  const store = await createSyncedStorage({
    collection: settingsName,
    storage: memoryAdapter(`sync-test-${tag}-settings-${Date.now()}-${Math.random()}`),
    baseUrl,
    token,
    maxRetries: 1,
    retryBaseDelayMs: 300,
  })
  await store.initialize()
  return store
}

async function resetServer() {
  const data = await serverDataCollection('reset')
  let deletedDocs = 0
  for (const doc of await data.list()) {
    await data.delete(doc.id)
    deletedDocs += 1
  }
  if (deletedDocs > 0) await data.sync()
  const settings = await serverSettingsStore('reset')
  const entries = await settings.entries()
  for (const key of Object.keys(entries)) await settings.removeItem(key)
  if (Object.keys(entries).length > 0) await settings.sync()
  return { deletedDocs, deletedSettings: Object.keys(entries).length }
}

async function serverSnapshot() {
  const data = await serverDataCollection('read')
  const docs = await data.list()
  const settings = await serverSettingsStore('read')
  const kv = await settings.entries()
  const live = docs.filter((doc) => !doc.id.includes('~conflict~'))
  return {
    docs,
    kv,
    lists: live.map((doc) => doc.payload).filter((payload) => payload?.kind === 'list'),
    tasks: live.map((doc) => doc.payload).filter((payload) => payload?.kind === 'task'),
    conflicts: docs.filter((doc) => doc.id.includes('~conflict~')),
  }
}

async function putRawServerDoc(id, payload) {
  const data = await serverDataCollection('seed')
  await data.put(id, payload)
  await data.sync()
}

async function deleteRawServerDoc(id) {
  const data = await serverDataCollection('cleanup')
  await data.delete(id)
  await data.sync()
}

/* -------------------------------------------------------------------------- */
/* Browser profile helpers                                                     */
/* -------------------------------------------------------------------------- */

function watchPage(app, page) {
  page.on('pageerror', (error) => app.errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') app.errors.push(`console.error: ${message.text()}`)
  })
  return page
}

async function launchProfile({ name, dir = null }) {
  const userDataDir =
    dir || fs.mkdtempSync(path.join(os.tmpdir(), `ext-work-todo-sync-${name}-`))
  profileDirs.add(userDataDir)
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium',
    acceptDownloads: true,
    args: [
      `--disable-extensions-except=${projectRoot}`,
      `--load-extension=${projectRoot}`,
    ],
  })
  liveContexts.add(context)
  context.on('close', () => liveContexts.delete(context))
  const serviceWorker =
    context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 15_000 }))
  const extensionId = new URL(serviceWorker.url()).host
  const app = { name, ctx: context, dir: userDataDir, id: extensionId, sw: serviceWorker, errors: [] }
  for (const page of context.pages()) {
    if (page.url().includes(`${extensionId}/options.html`)) await page.close()
  }
  app.control = await openOptions(app)
  return app
}

async function relaunchProfile(app) {
  const { name, dir } = app
  await app.ctx.close()
  await sleep(400)
  return launchProfile({ name, dir })
}

async function openPopup(app) {
  const page = await app.ctx.newPage()
  watchPage(app, page)
  await page.setViewportSize({ width: 780, height: 600 })
  await page.goto(`chrome-extension://${app.id}/popup.html`)
  await page.locator('#quick-add-input').waitFor()
  return page
}

async function selectOptionsTab(page, tab) {
  const button = page.locator(`#tab-${tab}`)
  await button.click()
  await page.locator(`#panel-${tab}`).waitFor({ state: 'visible' })
}

async function openOptions(app) {
  const page = await app.ctx.newPage()
  watchPage(app, page)
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.goto(`chrome-extension://${app.id}/options.html`)
  await page.locator('#tab-preferences').waitFor()
  await selectOptionsTab(page, 'connection')
  return page
}

async function extEval(app, fn, arg) {
  return app.control.evaluate(fn, arg)
}

async function getStatus(app) {
  return extEval(
    app,
    async () =>
      (await chrome.storage.local.get('ext-work-todo:dataroost:status'))[
        'ext-work-todo:dataroost:status'
      ] || null,
  )
}

async function getState(app) {
  return extEval(
    app,
    async () =>
      (await chrome.storage.local.get('ext-work-todo:state'))['ext-work-todo:state'] || null,
  )
}

async function getStorageAll(app) {
  return extEval(app, async () => chrome.storage.local.get(null))
}

async function waitFor(app, predicate, { timeout = 15_000, label = 'condition', interval = 150 } = {}) {
  const deadline = Date.now() + timeout
  let lastValue
  while (Date.now() < deadline) {
    try {
      lastValue = await predicate()
      if (lastValue) return lastValue
    } catch (error) {
      lastValue = error
    }
    await sleep(interval)
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(lastValue)?.slice(0, 300)})`)
}

async function waitForStatus(app, predicate, options = {}) {
  return waitFor(
    app,
    async () => {
      const status = await getStatus(app)
      return status && predicate(status) ? status : false
    },
    options,
  )
}

async function addTaskUi(page, title) {
  await page.locator('#quick-add-input').fill(title)
  await page.locator('#quick-add-input').press('Enter')
  await page.locator('.task-card', { hasText: title }).first().waitFor()
}

async function openTaskEditor(page, title) {
  await page.locator('.task-card', { hasText: title }).first().locator('.task-title').click()
  await page.locator('#task-dialog[open]').waitFor()
}

// Deliberately malformed as a real credential (valid format, unknown to the server); split so secret scanners stay quiet.
const INVALID_TOKEN = ['dr_', 'invalidtoken', '000000000000000000000000'].join('')

async function pickCustomOption(page, selectId, value) {
  await page.locator(`#${selectId}-button`).click()
  const listbox = page.locator(`#${selectId}-options`)
  await listbox.waitFor({ state: 'visible' })
  await listbox.locator(`[role="option"][data-value="${value}"]`).click()
  await listbox.waitFor({ state: 'hidden' })
}

async function saveConfigUi(app, page, { tokenValue, interval = 1, customBaseUrl = null } = {}) {
  await selectOptionsTab(page, 'connection')
  const targetBaseUrl =
    customBaseUrl || (baseUrl !== 'http://127.0.0.1:8654' ? baseUrl : null)
  if (targetBaseUrl) await page.locator('#base-url').fill(targetBaseUrl)
  if (tokenValue !== undefined) await page.locator('#token').fill(tokenValue)
  await pickCustomOption(page, 'interval', String(interval))
  const before = await getStatus(app)
  await page.locator('#save-config-btn').click()
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    const errorText = (await page.locator('#config-error').textContent())?.trim()
    if (errorText) throw new Error(`Options rejected config: ${errorText}`)
    const status = await getStatus(app)
    if (
      status &&
      status.configured &&
      status.state !== 'syncing' &&
      status.state !== 'idle' &&
      status.updatedAt !== before?.updatedAt
    ) {
      return status
    }
    await sleep(150)
  }
  throw new Error('Timed out waiting for configuration save to settle')
}

async function syncNowUi(app, page) {
  await selectOptionsTab(page, 'sync')
  await waitForStatus(app, (status) => status.state !== 'syncing', {
    timeout: 20_000,
    label: 'sync button to become clickable',
  })
  const before = await getStatus(app)
  await page.locator('#sync-now-btn').click()
  // A debounced "change" sync may run immediately after the manual sync and update the status again.
  // Both indicate that the click completed and all queued work reached the server, so do not require
  // lastTrigger to remain "manual" at the moment we sample it.
  return waitForStatus(
    app,
    (status) => status.state !== 'syncing' && status.updatedAt !== before.updatedAt,
    { timeout: 25_000, label: 'manual sync to finish' },
  )
}

async function taskTitles(app) {
  const state = await getState(app)
  return state.tasks.filter((task) => !task.archived).map((task) => task.title)
}

async function setDefaultPriorityUi(app, value) {
  await selectOptionsTab(app.control, 'preferences')
  await pickCustomOption(app.control, 'default-priority', value)
  await waitFor(
    app,
    async () => {
      const state = await getState(app)
      return state?.settings?.defaultPriority === value
    },
    { timeout: 8_000, label: `default priority ${value}` },
  )
}

/* -------------------------------------------------------------------------- */
/* Scenarios                                                                   */
/* -------------------------------------------------------------------------- */

async function scenarioCoreAndTimer() {
  step('Push, pull, and real periodic chrome.alarms synchronization (A ↔ B)')
  const reset = await resetServer()
  pass('test collections reset', `deleted ${reset.deletedDocs} docs / ${reset.deletedSettings} settings`)

  const a = await launchProfile({ name: 'A' })
  const optionsA = a.control
  const statusA = await saveConfigUi(a, optionsA, { tokenValue: token, interval: 1 })
  assert.equal(statusA.state, 'synced')
  pass('profile A saved config and initialized collections', `interval=${statusA.intervalMinutes} min`)

  const popupA = await openPopup(a)
  await addTaskUi(popupA, '任务 A1')
  await waitForStatus(a, (status) => status.state === 'synced' && status.pendingCount === 0 && status.lastSyncAt, {
    timeout: 15_000,
    label: 'A push to finish',
  })
  const server = await waitFor(
    a,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === '任务 A1') ? snapshot : false
    },
    { timeout: 15_000, label: 'server to receive 任务 A1' },
  )
  assert.ok(server.lists.some((list) => list.name === '收件箱'))
  pass('local create pushed to DataRoost', 'list + task are present on the server')

  const b = await launchProfile({ name: 'B' })
  const optionsB = b.control
  const statusB = await saveConfigUi(b, optionsB, { tokenValue: token, interval: 1 })
  assert.equal(statusB.state, 'synced')
  const popupB = await openPopup(b)
  await popupB.locator('.task-card', { hasText: '任务 A1' }).waitFor()
  pass('second client pulled server data on first connect', 'B shows 任务 A1 without extra action')

  // Exercise the KV collection too: a settings change must reach the server.
  await setDefaultPriorityUi(b, 'high')
  await waitFor(
    b,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.kv.defaultPriority === 'high'
    },
    { timeout: 12_000, label: 'KV setting to reach server' },
  )
  pass('KV settings collection synced a preference change', 'defaultPriority=high on server')

  await addTaskUi(popupB, '周期同步验证')
  await waitFor(
    b,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === '周期同步验证')
    },
    { timeout: 15_000, label: 'server to receive 周期同步验证' },
  )

  // No button is clicked in A: wait for the 1-minute alarm to pull B's task and update local timer status.
  const timerStart = Date.now()
  const timerStatus = await waitFor(
    a,
    async () => {
      const status = await getStatus(a)
      if (!status || status.timerSyncCount < 1) return false
      const state = await getState(a)
      return state.tasks.some((task) => task.title === '周期同步验证') ? status : false
    },
    { timeout: 90_000, label: 'A periodic alarm sync', interval: 500 },
  )
  const elapsedSeconds = Math.round((Date.now() - timerStart) / 1000)
  assert.ok(timerStatus.timerSyncCount >= 1)
  assert.ok(timerStatus.lastTimerSyncAt)
  pass(
    'periodic alarm synced without any click',
    `timerSyncCount=${timerStatus.timerSyncCount}, lastTimerSyncAt=${timerStatus.lastTimerSyncAt}, waited ≈${elapsedSeconds}s`,
  )

  // Timer sync must stay read-only when there is no business change: no heartbeat keys or empty writes.
  const afterTimer = await serverSnapshot()
  assert.equal(afterTimer.kv.syncCount, undefined)
  assert.equal(afterTimer.kv.lastTimerTick, undefined)
  assert.deepEqual(Object.keys(afterTimer.kv).sort(), ['defaultPriority'])
  pass(
    'periodic alarm pushed no diagnostic heartbeat or empty KV writes',
    `server settings keys=${Object.keys(afterTimer.kv).join(', ')}`,
  )
  return { a, popupA, optionsA, b, popupB, optionsB }
}

async function scenarioConflict(ctx) {
  step('Conflict copy creation, UI prompt, import, sync cleanup (A offline ↔ B online)')
  const { a, popupA, optionsA, b, popupB, optionsB } = ctx
  const originalTitle = '周期同步验证'
  const localTitle = 'A 离线版本'
  const serverTitle = 'B 服务器版本'

  await a.ctx.setOffline(true)
  await openTaskEditor(popupA, originalTitle)
  await popupA.locator('#task-title').fill(localTitle)
  await popupA.locator('#task-save-btn').click()
  await popupA.locator('#task-dialog').waitFor({ state: 'hidden' })
  await waitForStatus(a, (status) => status.state === 'offline', {
    timeout: 12_000,
    label: 'A to report offline after queued edit',
  })
  const serverBefore = await serverSnapshot()
  assert.ok(serverBefore.tasks.some((task) => task.title === originalTitle))
  pass('offline edit stays local', 'server still has the old title while A shows the local edit')

  await openTaskEditor(popupB, originalTitle)
  await popupB.locator('#task-title').fill(serverTitle)
  await popupB.locator('#task-save-btn').click()
  await popupB.locator('#task-dialog').waitFor({ state: 'hidden' })
  const bSync = await syncNowUi(b, optionsB)
  assert.equal(bSync.state, 'synced')
  await waitFor(
    b,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === serverTitle)
    },
    { timeout: 12_000, label: 'server to receive B title' },
  )

  await a.ctx.setOffline(false)
  const aSync = await syncNowUi(a, optionsA)
  assert.equal(aSync.state, 'synced')
  const aState = await getState(a)
  const aOriginal = aState.tasks.find((task) => task.id === aState.tasks.find((t) => t.title === serverTitle)?.id)
  assert.ok(aOriginal, 'A adopted the server version of the conflicting record')
  assert.equal(aOriginal.title, serverTitle)
  assert.equal(aState.conflicts.length, 1)
  assert.equal(aState.conflicts[0].kind, 'task')
  assert.equal(aState.conflicts[0].valid, true)
  assert.equal(aState.conflicts[0].payload.title, localTitle)
  pass('conflict produced a conflict copy without silent overwrite', `conflicts=${aState.conflicts.length}`)

  await popupA.locator('#banner').waitFor({ state: 'visible' })
  const bannerText = await popupA.locator('#banner-text').textContent()
  assert.match(bannerText, /冲突副本/)
  await selectOptionsTab(optionsA, 'conflicts')
  await optionsA.locator('.conflict-item').waitFor()
  assert.match(await optionsA.locator('.conflict-item').textContent(), new RegExp(localTitle))
  pass('popup banner and options conflict center both show the copy', bannerText.trim())

  await optionsA.locator('.conflict-item').getByRole('button', { name: '导入为新任务' }).click()
  await waitFor(
    a,
    async () => {
      const state = await getState(a)
      return state.conflicts.length === 0 && state.tasks.some((task) => task.title === localTitle)
    },
    { timeout: 10_000, label: 'conflict import' },
  )
  await waitForStatus(a, (status) => status.state === 'synced', {
    timeout: 15_000,
    label: 'A to finish syncing imported conflict copy',
  })
  await syncNowUi(a, optionsA)
  const serverAfterImport = await serverSnapshot()
  assert.ok(serverAfterImport.tasks.some((task) => task.title === localTitle))
  assert.equal(serverAfterImport.conflicts.length, 0)
  const bAfter = await syncNowUi(b, optionsB)
  assert.equal(bAfter.state, 'synced')
  const bTitles = await taskTitles(b)
  assert.ok(bTitles.includes(localTitle))
  assert.ok(bTitles.includes(serverTitle))
  pass('conflict copy imported as a new task and removed from both clients and server', '0 conflict docs remain')

  // A second conflict verifies the other resolution path: deleting a conflict copy (with confirm).
  const deleteBase = '副本删除测试'
  const deleteLocal = 'A 删除副本本地'
  const deleteServer = 'B 删除副本服务器'
  await addTaskUi(popupA, deleteBase)
  await waitFor(
    a,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === deleteBase)
    },
    { timeout: 12_000, label: 'server to receive conflict-delete test task' },
  )
  await syncNowUi(b, optionsB)
  await popupB.locator('.task-card', { hasText: deleteBase }).waitFor()
  await a.ctx.setOffline(true)
  await openTaskEditor(popupA, deleteBase)
  await popupA.locator('#task-title').fill(deleteLocal)
  await popupA.locator('#task-save-btn').click()
  await popupA.locator('#task-dialog').waitFor({ state: 'hidden' })
  await waitForStatus(a, (status) => status.state === 'offline', {
    timeout: 12_000,
    label: 'A offline for second conflict',
  })
  await openTaskEditor(popupB, deleteBase)
  await popupB.locator('#task-title').fill(deleteServer)
  await popupB.locator('#task-save-btn').click()
  await popupB.locator('#task-dialog').waitFor({ state: 'hidden' })
  await syncNowUi(b, optionsB)
  await waitFor(
    b,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === deleteServer)
    },
    { timeout: 12_000, label: 'server to receive second conflict server title' },
  )
  await a.ctx.setOffline(false)
  await syncNowUi(a, optionsA)
  await selectOptionsTab(optionsA, 'conflicts')
  await optionsA.locator('.conflict-item').waitFor()
  assert.match(await optionsA.locator('.conflict-item').textContent(), new RegExp(deleteLocal))
  optionsA.once('dialog', (dialog) => dialog.accept())
  await optionsA.locator('.conflict-item').getByRole('button', { name: '删除副本' }).click()
  await waitFor(
    a,
    async () => {
      const state = await getState(a)
      return state.conflicts.length === 0 && state.tasks.some((task) => task.title === deleteServer)
    },
    { timeout: 10_000, label: 'conflict delete' },
  )
  await waitForStatus(a, (status) => status.state === 'synced', {
    timeout: 15_000,
    label: 'A to sync conflict deletion',
  })
  await syncNowUi(a, optionsA)
  const serverAfterDelete = await serverSnapshot()
  assert.equal(serverAfterDelete.conflicts.length, 0)
  assert.equal(serverAfterDelete.tasks.some((task) => task.title === deleteLocal), false)
  const aAfterDelete = await getState(a)
  assert.equal(aAfterDelete.tasks.some((task) => task.title === deleteLocal), false)
  const bAfterDelete = await syncNowUi(b, optionsB)
  assert.equal(bAfterDelete.state, 'synced')
  assert.equal((await taskTitles(b)).includes(deleteLocal), false)
  pass('conflict copy deleted with confirmation after sync; local intent not imported', 'conflicts=0 on A, B and server')
}

async function scenarioOfflineRestart(ctx) {
  step('Offline edit, browser/Service Worker restart, and outbox recovery (A)')
  let a = ctx.a
  const popupA = ctx.popupA
  await a.ctx.setOffline(true)
  await addTaskUi(popupA, '离线并重启的任务')
  await waitForStatus(a, (status) => status.state === 'offline', {
    timeout: 12_000,
    label: 'A offline status',
  })
  const beforeRestart = await taskTitles(a)
  assert.ok(beforeRestart.includes('离线并重启的任务'))
  const serverBefore = await serverSnapshot()
  assert.equal(serverBefore.tasks.some((task) => task.title === '离线并重启的任务'), false)

  // Close the entire browser while offline, then reopen the same profile online.
  await a.ctx.close()
  await sleep(500)
  a = await launchProfile({ name: 'A-restarted', dir: a.dir })
  ctx.a = a
  ctx.popupA = await openPopup(a)
  ctx.optionsA = a.control
  const startedAt = Date.now()
  let syncedAutomatically = false
  try {
    await waitForStatus(a, (status) => status.state === 'synced', {
      timeout: 8_000,
      label: 'automatic sync after restart',
    })
    syncedAutomatically = true
  } catch {
    // Startup events are not guaranteed for every launch path; a manual sync still proves the durable outbox.
  }
  if (!syncedAutomatically) {
    const status = await syncNowUi(a, a.control)
    assert.equal(status.state, 'synced')
  }
  await waitFor(
    a,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === '离线并重启的任务')
    },
    { timeout: 15_000, label: 'server to receive task after restart' },
  )
  const recoveredState = await getState(a)
  assert.ok(recoveredState.tasks.some((task) => task.title === '离线并重启的任务'))
  pass(
    'offline edit survived a full browser/SW restart and reached the server',
    `${syncedAutomatically ? 'sync triggered automatically' : 'sync triggered after reconnect'} after ≈${Math.round((Date.now() - startedAt) / 1000)}s`,
  )
}

async function scenarioResyncRequired(ctx) {
  step('resync_required full resync keeps an unpushed local modification (A)')
  const a = ctx.a
  const popupA = ctx.popupA
  await a.ctx.setOffline(true)
  await addTaskUi(popupA, '重同步期间保留的本地修改')
  await waitForStatus(a, (status) => status.state === 'offline', {
    timeout: 12_000,
    label: 'A offline before cursor tamper',
  })

  const tamper = await extEval(
    a,
    async ({ collection }) => {
      const all = await chrome.storage.local.get(null)
      const key = Object.keys(all).find(
        (name) => name.startsWith('dataroost:ext-work-todo-data-') && name.endsWith(':state'),
      )
      if (!key) return { ok: false, reason: 'adapter state key not found' }
      const raw = all[key]
      const state = typeof raw === 'string' ? JSON.parse(raw) : structuredClone(raw)
      if (!state.cursors?.[collection]) return { ok: false, reason: 'collection cursor not found' }
      const before = state.cursors[collection].since
      state.cursors[collection].since = 990_000_000
      await chrome.storage.local.set({ [key]: typeof raw === 'string' ? JSON.stringify(state) : state })
      return { ok: true, before, after: state.cursors[collection].since, storageType: typeof raw }
    },
    { collection: dataName },
  )
  assert.equal(tamper.ok, true, JSON.stringify(tamper))

  // Restart so the SDK must load the tampered cursor from chrome.storage.local.
  const offlineStatus = await getStatus(a)
  const relaunched = await relaunchProfile(a)
  ctx.a = relaunched
  ctx.popupA = await openPopup(relaunched)
  let status
  try {
    // Capture the first sync after restart before any manual sync can overwrite its summary.
    status = await waitForStatus(
      relaunched,
      (current) =>
        current.state === 'synced' && current.updatedAt !== offlineStatus.updatedAt,
      { timeout: 8_000, label: 'first sync after cursor tamper' },
    )
  } catch {
    status = await syncNowUi(relaunched, relaunched.control)
  }
  assert.equal(status.state, 'synced')
  assert.equal(status.lastSummary?.resynced, true, 'SDK reported a full resync round')
  const state = await getState(relaunched)
  assert.ok(state.tasks.some((task) => task.title === '重同步期间保留的本地修改'))
  await waitFor(
    relaunched,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === '重同步期间保留的本地修改')
    },
    { timeout: 12_000, label: 'server to receive pending task after resync' },
  )
  pass(
    'cursor ahead of server head triggered resync_required and kept local intent',
    `cursor ${tamper.before}→${tamper.after}, summary.resynced=${status.lastSummary.resynced}`,
  )
}

async function scenarioStrategies() {
  step('First-connect strategy_required, server-wins confirmation, and merge')
  // A fresh client with local data plus an existing server must stop at needs_strategy.
  const c = await launchProfile({ name: 'C' })
  const popupC = await openPopup(c)
  await addTaskUi(popupC, '仅本地 C 任务')
  await setDefaultPriorityUi(c, 'low')
  const cStatus = await saveConfigUi(c, c.control, { tokenValue: token, interval: 1 })
  assert.equal(cStatus.state, 'needs_strategy')
  assert.ok(cStatus.needsStrategy.includes('data'))
  assert.ok(cStatus.needsStrategy.includes('settings'))
  await c.control.locator('#strategy-card').waitFor({ state: 'visible' })
  const serverBeforeChoice = await serverSnapshot()
  assert.equal(serverBeforeChoice.tasks.some((task) => task.title === '仅本地 C 任务'), false)
  assert.ok((await taskTitles(c)).includes('仅本地 C 任务'))
  pass('both sides populated → needs_strategy, nothing overwritten before the choice', 'local and server untouched')

  await c.control.locator('#choose-server-wins-btn').click()
  await c.control.locator('#server-wins-dialog[open]').waitFor()
  assert.equal(await c.control.locator('#server-wins-confirm').isDisabled(), true)
  const dialogText = await c.control.locator('#server-wins-dialog').textContent()
  assert.match(dialogText, /丢弃本地同步集合中的全部数据和未推送修改/)
  await c.control.locator('#server-wins-check').check()
  assert.equal(await c.control.locator('#server-wins-confirm').isEnabled(), true)
  pass('server-wins is blocked behind an explicit second confirmation that explains local data loss')

  await c.control.locator('#server-wins-confirm').click()
  const afterWins = await waitForStatus(
    c,
    (status) => status.lastTrigger === 'initialize' && status.state === 'synced',
    { timeout: 20_000, label: 'server-wins initialize' },
  )
  assert.equal(afterWins.state, 'synced')
  const cTasks = await taskTitles(c)
  assert.equal(cTasks.includes('仅本地 C 任务'), false)
  assert.ok(cTasks.includes('B 服务器版本'))
  const cState = await getState(c)
  assert.equal(cState.settings.defaultPriority, 'high')
  await waitFor(
    c,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === 'B 服务器版本') && snapshot.kv.defaultPriority === 'high'
    },
    { timeout: 10_000, label: 'server snapshot after server-wins' },
  )
  pass('server-wins discarded local sync data (tasks + settings) and adopted the server snapshot', `remaining tasks=${cTasks.length}`)
  await c.ctx.close()

  // Merge keeps both sides, and invalid foreign records are surfaced without being deleted.
  await putRawServerDoc('task-invalid-example', { schemaVersion: 1, kind: 'task', title: '' })
  const d = await launchProfile({ name: 'D' })
  const popupD = await openPopup(d)
  await addTaskUi(popupD, '仅本地 D 任务')
  await setDefaultPriorityUi(d, 'low')
  const dStatus = await saveConfigUi(d, d.control, { tokenValue: token, interval: 1 })
  assert.equal(dStatus.state, 'needs_strategy')
  assert.ok(dStatus.needsStrategy.includes('data'))
  assert.ok(dStatus.needsStrategy.includes('settings'))
  await d.control.locator('#strategy-card').waitFor({ state: 'visible' })
  await d.control.locator('#choose-merge-btn').click()
  const afterMerge = await waitForStatus(
    d,
    (status) => status.lastTrigger === 'initialize' && status.state === 'synced',
    { timeout: 20_000, label: 'merge initialize' },
  )
  assert.equal(afterMerge.state, 'synced')
  const dState = await getState(d)
  const dTitles = dState.tasks.filter((task) => !task.archived).map((task) => task.title)
  assert.ok(dTitles.includes('仅本地 D 任务'))
  assert.ok(dTitles.includes('B 服务器版本'))
  assert.equal(dState.settings.defaultPriority, 'low')
  assert.ok(dState.issues.some((issue) => issue.code === 'invalid_record' && issue.id === 'task-invalid-example'))
  assert.equal(dState.issues.some((issue) => issue.code === 'unknown_setting'), false)
  await selectOptionsTab(d.control, 'conflicts')
  await d.control.locator('#issues-list').waitFor()
  assert.match(await d.control.locator('#issues-list').textContent(), /invalid_record/)
  pass('merge kept local and server data (tasks + KV settings)', `local task + local priority + server data + ${dState.issues.length} reported issue`)

  await syncNowUi(d, d.control)
  await waitFor(
    d,
    async () => {
      const snapshot = await serverSnapshot()
      return (
        snapshot.tasks.some((task) => task.title === '仅本地 D 任务') &&
        snapshot.kv.defaultPriority === 'low'
      )
    },
    { timeout: 12_000, label: 'server to receive merged local task + setting' },
  )
  const serverAfterMerge = await serverSnapshot()
  assert.ok(serverAfterMerge.tasks.some((task) => task.title === '任务 A1'))
  assert.ok(serverAfterMerge.tasks.some((task) => task.title === 'B 服务器版本'))
  assert.ok(serverAfterMerge.tasks.some((task) => task.title === '仅本地 D 任务'))
  pass('merged local task and KV setting uploaded; earlier data preserved', `server tasks=${serverAfterMerge.tasks.length}, defaultPriority=low`)

  await deleteRawServerDoc('task-invalid-example')
  await syncNowUi(d, d.control)
  await d.ctx.close()
}

async function scenarioAuthAndPrivacy() {
  step('Invalid token handling, client cache reset, recovery, and storage hygiene')
  const e = await launchProfile({ name: 'E' })
  const badStatus = await saveConfigUi(e, e.control, { tokenValue: INVALID_TOKEN, interval: 1 })
  assert.equal(badStatus.state, 'auth_error')
  assert.equal(badStatus.lastError?.code === 'auth_error' || badStatus.lastError?.code === 'unauthorized', true)
  await selectOptionsTab(e.control, 'sync')
  await e.control.locator('#status-error').waitFor({ state: 'visible' })
  const errorText = await e.control.locator('#status-error').textContent()
  assert.match(errorText, /Token/)
  pass('invalid token becomes auth_error with a clear reconfiguration message', errorText.trim())

  const popupE = await openPopup(e)
  await popupE.locator('#banner').waitFor({ state: 'visible' })
  const banner = await popupE.locator('#banner-text').textContent()
  assert.match(banner, /Token/)
  await addTaskUi(popupE, '认证失败期间的本地任务')
  assert.ok((await taskTitles(e)).includes('认证失败期间的本地任务'))
  const queuedState = await getState(e)
  assert.ok(queuedState.pendingOps.length >= 1)
  assert.equal((await getStatus(e)).state, 'auth_error')
  pass('local TODO features still work while auth is failing', `pendingOps queued=${queuedState.pendingOps.length}, status stays auth_error`)

  const goodStatus = await saveConfigUi(e, e.control, { tokenValue: token, interval: 1 })
  // The server already has data and the local task was queued while auth was failing, so the first valid
  // connection must stop for an explicit strategy instead of silently uploading or overwriting.
  assert.equal(goodStatus.state, 'needs_strategy')
  await e.control.locator('#strategy-card').waitFor({ state: 'visible' })
  await e.control.locator('#choose-merge-btn').click()
  const mergedStatus = await waitForStatus(
    e,
    (status) => status.lastTrigger === 'initialize' && status.state === 'synced',
    { timeout: 20_000, label: 'auth recovery merge' },
  )
  assert.equal(mergedStatus.state, 'synced')
  await waitFor(
    e,
    async () => {
      const snapshot = await serverSnapshot()
      return snapshot.tasks.some((task) => task.title === '认证失败期间的本地任务')
    },
    { timeout: 12_000, label: 'server to receive auth-recovery task' },
  )
  assert.ok((await taskTitles(e)).includes('认证失败期间的本地任务'))
  pass(
    'valid token cleared the failed client; queued work then merged explicitly and uploaded',
    'needs_strategy → merge → synced',
  )

  // Token must only appear in the dedicated config key and never in UI/status/state bytes.
  const storage = await getStorageAll(e)
  const leakingKeys = Object.entries(storage)
    .filter(([key, value]) => key !== 'ext-work-todo:dataroost:config' && JSON.stringify(value).includes(token))
    .map(([key]) => key)
  assert.deepEqual(leakingKeys, [])
  assert.equal(storage['ext-work-todo:dataroost:config'].token, token)
  const statusBytes = JSON.stringify(storage['ext-work-todo:dataroost:status'])
  const stateBytes = JSON.stringify(storage['ext-work-todo:state'])
  assert.equal(statusBytes.includes(token), false)
  assert.equal(stateBytes.includes(token), false)
  const optionsHtml = await e.control.locator('html').innerHTML()
  assert.equal(optionsHtml.includes(token), false)
  const popupHtml = await popupE.locator('html').innerHTML()
  assert.equal(popupHtml.includes(token), false)
  pass(
    'token is confined to the dedicated config key',
    `${Object.keys(storage).length} storage keys checked; status/state/options/popup contain no token`,
  )
  const eErrors = [...e.errors]
  await e.ctx.close()
  return eErrors
}

async function scenarioPermissionDenied() {
  step('Host permission missing: graceful degradation and clear prompt')
  const f = await launchProfile({ name: 'F' })
  const optionsF = f.control
  // Headless Chromium has no UI for the native host-permission prompt, so stub the request as denied
  // to exercise the options page's own denial handling. The missing-permission background path below
  // is real (no stub): the stored origin simply has no granted permission.
  await optionsF.evaluate(() => {
    chrome.permissions.request = async () => false
  })
  await optionsF.locator('#base-url').fill('http://localhost:8654')
  await optionsF.locator('#token').fill(token)
  await optionsF.locator('#save-config-btn').click()
  await waitFor(
    f,
    async () => {
      const errorText = (await optionsF.locator('#config-error').textContent())?.trim()
      return errorText && /权限/.test(errorText) ? errorText : false
    },
    { timeout: 8_000, label: 'options permission denial message' },
  )
  const deniedText = await optionsF.locator('#config-error').textContent()
  const configAfterDenial = await extEval(
    f,
    async () => (await chrome.storage.local.get('ext-work-todo:dataroost:config'))['ext-work-todo:dataroost:config'] || null,
  )
  assert.equal(configAfterDenial, null)
  const popupF = await openPopup(f)
  await addTaskUi(popupF, '无同步权限时的本地任务')
  pass('denied optional host permission leaves config unsaved, sync off, local features working', deniedText.trim())

  // Simulate a stored config whose host permission was later revoked.
  await extEval(
    f,
    async ({ tokenValue, base, dataCollection, settingsCollection }) => {
      await chrome.storage.local.set({
        'ext-work-todo:dataroost:config': {
          baseUrl: base,
          token: tokenValue,
          dataCollection,
          settingsCollection,
          intervalMinutes: 1,
        },
      })
    },
    { tokenValue: token, base: 'http://localhost:8654', dataCollection: dataName, settingsCollection: settingsName },
  )
  await popupF.close()
  const popupF2 = await openPopup(f)
  await extEval(
    f,
    async () => {
      await chrome.runtime.sendMessage({ type: 'ext-work-todo:dataroost:sync-now' })
    },
  )
  const permissionStatus = await waitForStatus(f, (status) => status.state === 'permission_missing', {
    timeout: 10_000,
    label: 'permission_missing status',
  })
  assert.equal(permissionStatus.state, 'permission_missing')
  await popupF2.locator('#banner').waitFor({ state: 'visible' })
  const permissionBanner = await popupF2.locator('#banner-text').textContent()
  assert.match(permissionBanner, /主机权限/)
  assert.match(await popupF2.locator('#sync-label').textContent(), /缺少主机权限/)
  await addTaskUi(popupF2, '缺权限状态下继续本地添加')
  assert.ok((await taskTitles(f)).includes('缺权限状态下继续本地添加'))
  pass('stored config with missing host permission reports permission_missing and stays fully usable locally', permissionBanner.trim())
  await f.ctx.close()
}

async function authOnlyCheck() {
  step('Revoked/invalid token check (--auth-only)')
  const app = await launchProfile({ name: 'auth-check' })
  const status = await saveConfigUi(app, app.control, { tokenValue: token, interval: 1 })
  assert.equal(status.state, 'auth_error', `expected auth_error, got ${status.state}`)
  await selectOptionsTab(app.control, 'sync')
  const badgeText = await app.control.locator('#sync-state-badge').textContent()
  const errorText = await app.control.locator('#status-error').textContent()
  assert.match(errorText, /Token/)
  await app.control.locator('#status-error').waitFor({ state: 'visible' })
  const popup = await openPopup(app)
  await popup.locator('#banner').waitFor({ state: 'visible' })
  const banner = await popup.locator('#banner-text').textContent()
  assert.match(banner, /Token/)
  await addTaskUi(popup, 'Token 失效后本地仍可创建任务')
  assert.ok((await taskTitles(app)).includes('Token 失效后本地仍可创建任务'))
  pass('revoked token produces auth_error, a reconfiguration prompt, and local degradation', `${badgeText.trim()} / ${errorText.trim()}`)
  await app.ctx.close()
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

async function main() {
  if (authOnly) {
    await authOnlyCheck()
  } else {
    const ctx = await scenarioCoreAndTimer()
    await scenarioConflict(ctx)
    await scenarioOfflineRestart(ctx)
    await scenarioResyncRequired(ctx)
    // ctx.a was relaunched in the resync scenario; the old context/options references are no longer used.
    const aErrors = [...ctx.a.errors]
    await ctx.a.ctx.close()
    try {
      await ctx.b.ctx.close()
    } catch {
      // B may already be closed if an earlier assertion failed; cleanup is handled in finally.
    }
    await scenarioStrategies()
    const eErrors = await scenarioAuthAndPrivacy()
    await scenarioPermissionDenied()
    const allErrors = [...aErrors, ...ctx.b.errors, ...eErrors]
    assert.deepEqual(allErrors, [], 'extension pages must not emit console errors or uncaught exceptions')
    pass('extension page error capture', '0 console errors / 0 page errors across sync profiles')
  }

  console.log('\n=== DataRoost integration summary ===')
  for (const result of results) {
    console.log(`- ${result.name}: PASS${result.evidence ? ` (${result.evidence})` : ''}`)
  }
  console.log(`\nAll ${results.length} sync checks passed.`)
}

main()
  .catch((error) => {
    console.error('\nSYNC TEST FAILED:', error?.stack || error)
    process.exitCode = 1
  })
  .finally(async () => {
    for (const context of [...liveContexts]) {
      try {
        await context.close()
      } catch {
        // Context may already be closed.
      }
    }
    if (!authOnly && !keepServer) {
      try {
        const cleaned = await resetServer()
        console.log(`Cleaned test collections: ${cleaned.deletedDocs} docs, ${cleaned.deletedSettings} settings`)
      } catch (error) {
        console.error('Cleanup failed:', error?.message || error)
      }
    }
    for (const dir of profileDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // Best effort cleanup.
      }
    }
  })
