import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import {
  ExtensionHarness,
  addDays,
  addTask,
  expectedFriday,
  openOptionsTab,
  openTaskEditor,
  pickOption,
  setRangeValue,
  todayLocalDateKey,
} from './helpers.mjs'

let harness

test.afterEach(async () => {
  if (harness) {
    await harness.close()
    harness = null
  }
})

test('loads unpacked, manages lists, creates tasks with defaults, archives on list deletion, and restores tasks', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()

  await expect(page.locator('#sync-label')).toHaveText('未配置同步')
  await expect(page.locator('#task-empty')).toContainText('还没有任务列表')

  // Quick add creates an inbox and places the newest task first.
  await addTask(page, '任务 A')
  await expect(page.locator('.list-name')).toHaveText(['收件箱'])
  await addTask(page, '任务 B')
  await expect(page.locator('.task-title')).toHaveText(['任务 B', '任务 A'])

  // Defaults come from settings and the current week's Friday.
  await openTaskEditor(page, '任务 A')
  await expect(page.locator('#task-priority')).toHaveValue('medium')
  await expect(page.locator('#task-due-date')).toHaveValue(expectedFriday())
  await page.locator('#task-dialog [data-close-dialog="task-dialog"]').first().click()
  await expect(page.locator('#task-dialog')).not.toHaveAttribute('open', '')

  // Create, rename, switch, and delete lists.
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('工作')
  await page.locator('#list-form button[type="submit"]').click()
  await expect(page.locator('#list-dialog')).not.toHaveAttribute('open', '')
  await expect(page.locator('.list-name')).toHaveText(['收件箱', '工作'])
  await addTask(page, '工作任务')
  await expect(page.locator('.task-title')).toHaveText(['工作任务'])

  await page.locator('.list-item', { hasText: '工作' }).locator('.list-select').click()
  await page.locator('.list-item', { hasText: '收件箱' }).locator('.list-select').click()
  await expect(page.locator('.task-title')).toHaveText(['任务 B', '任务 A'])

  const workItem = page.locator('.list-item', { hasText: '工作' }).first()
  await workItem.hover()
  await workItem.getByRole('button', { name: '重命名列表「工作」' }).click()
  await page.locator('#list-name').fill('项目')
  await page.locator('#list-form button[type="submit"]').click()
  await expect(page.locator('.list-name')).toHaveText(['收件箱', '项目'])

  const projectItem = page.locator('.list-item', { hasText: '项目' }).first()
  await projectItem.hover()
  await projectItem.getByRole('button', { name: '删除列表「项目」' }).click()
  await expect(page.locator('#confirm-dialog')).toBeVisible()
  await page.locator('#confirm-ok').click()
  await expect(page.locator('.list-name')).toHaveText(['收件箱'])
  await expect(page.locator('#tab-archive-count')).toHaveText('1')

  // The deleted list's active task was archived, not permanently deleted.
  await page.getByRole('tab', { name: /已归档/ }).click()
  await expect(page.locator('.archive-title')).toHaveText(['工作任务'])
  await page.locator('.archive-row', { hasText: '工作任务' }).getByRole('button', { name: '还原' }).click()
  await expect(page.locator('#tab-archive-count')).toHaveText('0')
  await expect(page.locator('.archive-row')).toHaveCount(0)

  await page.getByRole('tab', { name: /^任务/ }).click()
  await expect(page.locator('.task-title')).toHaveText(['工作任务', '任务 B', '任务 A'])

  const stored = await harness.getStoredState()
  const restored = stored.tasks.find((task) => task.title === '工作任务')
  expect(restored.archived).toBe(false)
  expect(restored.listId).toBe(stored.lists.find((list) => list.name === '收件箱').id)
  expect(stored.lists.find((list) => list.name === '项目').deletedAt).toBeTruthy()
  expect(harness.errors).toEqual([])
})

test('four task cards fit fully inside the 600px popup viewport without scrolling', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()
  for (const title of ['三个环境的agent安装', '生产环境香港新代理部署', '第三条信息', '第四条信息']) {
    await addTask(page, title)
  }
  await expect(page.locator('.task-card')).toHaveCount(4)
  const alignedWidths = await page.evaluate(() => {
    const width = (selector) => document.querySelector(selector).getBoundingClientRect().width
    return {
      quickAddInput: width('#quick-add-input'),
      searchInput: width('#task-search'),
      addButton: width('#quick-add button[type="submit"]'),
      filterButton: width('#filter-toggle'),
    }
  })
  expect(alignedWidths.addButton).toBe(72)
  expect(alignedWidths.filterButton).toBe(72)
  expect(Math.abs(alignedWidths.quickAddInput - alignedWidths.searchInput)).toBeLessThanOrEqual(1)
  const layout = await page.evaluate(() => {
    const view = document.querySelector('#view-tasks')
    const cards = [...document.querySelectorAll('.task-card')]
    const last = cards.at(-1).getBoundingClientRect()
    const viewRect = view.getBoundingClientRect()
    return {
      viewportHeight: window.innerHeight,
      bodyHeight: Math.round(document.body.getBoundingClientRect().height),
      viewClientHeight: view.clientHeight,
      viewScrollHeight: view.scrollHeight,
      lastCardBottom: Math.round(last.bottom),
      viewBottom: Math.round(viewRect.bottom),
    }
  })
  expect(layout.viewportHeight).toBe(600)
  expect(layout.bodyHeight).toBe(600)
  expect(layout.viewScrollHeight).toBeLessThanOrEqual(layout.viewClientHeight + 1)
  expect(layout.lastCardBottom).toBeLessThanOrEqual(layout.viewBottom - 8)
  await expect(page.locator('.task-card').last()).toBeInViewport({ ratio: 1 })
  expect(harness.errors).toEqual([])
})

test('edits tasks, couples progress and completion, suspends, and persists manual drag order', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()
  await addTask(page, '第一')
  await addTask(page, '第二')
  await expect(page.locator('.task-title')).toHaveText(['第二', '第一'])

  await openTaskEditor(page, '第一')
  await page.locator('#task-title').fill('第一（改）')
  await pickOption(page, 'task-priority', 'high')
  const newDue = addDays(todayLocalDateKey(), 4)
  await page.locator('#task-due-date').fill(newDue)
  await page.locator('#task-tags').fill('工作, 本周, 工作')
  await page.locator('#task-notes').fill('备注 Alpha\n第二行')
  await expect(page.locator('#task-progress-range')).toHaveAttribute('step', '5')
  await page.locator('#task-progress-number').fill('60')
  await expect(page.locator('#task-progress-range')).toHaveValue('60')
  await expect(page.locator('#task-progress-label')).toContainText('60%')
  await page.locator('#task-save-btn').click()
  await expect(page.locator('#task-dialog')).not.toHaveAttribute('open', '')

  const editedCard = page.locator('.task-card', { hasText: '第一（改）' })
  await expect(editedCard.locator('.tag-chip')).toHaveText(['#工作', '#本周'])
  await expect(editedCard.locator('.due-date')).toContainText(newDue)
  await expect(editedCard.locator('.progress-value')).toHaveText('60%')
  await expect(editedCard.locator('.pill-high')).toBeVisible()

  // Drag the first task above the second one within the same group.
  const secondCard = page.locator('.task-card', { hasText: '第二' })
  await editedCard.locator('.drag-handle').dragTo(secondCard, { targetPosition: { x: 100, y: 4 } })
  await expect(page.locator('.task-title')).toHaveText(['第一（改）', '第二'])
  expect((await harness.getStoredState()).tasks.find((task) => task.title === '第一（改）').order).toBeLessThan(
    (await harness.getStoredState()).tasks.find((task) => task.title === '第二').order,
  )

  // Checkbox completes the task and sets progress to 100%.
  await page.locator('.task-card', { hasText: '第一（改）' }).locator('.task-check').check()
  await expect(page.locator('.task-title')).toHaveText(['第二', '第一（改）'])
  let stored = await harness.getStoredState()
  expect(stored.tasks.find((task) => task.title === '第一（改）')).toMatchObject({ progress: 100, completed: true })

  // Lowering progress below 100% automatically reopens the task; dialog slider arrows use 5% steps.
  await openTaskEditor(page, '第一（改）')
  await page.locator('#task-progress-range').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('#task-progress-number')).toHaveValue('95')
  await page.locator('#task-progress-range').fill('50')
  await expect(page.locator('#task-progress-number')).toHaveValue('50')
  await expect(page.locator('#task-progress-label')).toContainText('未完成')
  await page.locator('#task-save-btn').click()
  stored = await harness.getStoredState()
  expect(stored.tasks.find((task) => task.title === '第一（改）')).toMatchObject({ progress: 50, completed: false })
  await expect(page.locator('.task-title')).toHaveText(['第一（改）', '第二'])

  // Suspend/resume moves a task after unsuspended tasks.
  const firstCard = page.locator('.task-card', { hasText: '第一（改）' })
  await firstCard.getByRole('button', { name: '挂起', exact: true }).click()
  await expect(page.locator('.task-title')).toHaveText(['第二', '第一（改）'])
  await expect(page.locator('.task-card', { hasText: '第一（改）' }).locator('.pill-suspended')).toBeVisible()
  await page.locator('.task-card', { hasText: '第一（改）' }).getByRole('button', { name: '取消挂起' }).click()
  await expect(page.locator('.task-title')).toHaveText(['第一（改）', '第二'])

  // Keyboard accessibility: Alt+ArrowDown moves within the same group.
  await page.locator('.task-card', { hasText: '第一（改）' }).locator('.drag-handle').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(page.locator('.task-title')).toHaveText(['第二', '第一（改）'])

  // Reopen the popup: all state persists.
  await page.close()
  const reopened = await harness.openPopup()
  await expect(reopened.locator('.task-title')).toHaveText(['第二', '第一（改）'])
  await expect(reopened.locator('.task-card', { hasText: '第一（改）' }).locator('.progress-value')).toHaveText('50%')
  await expect(reopened.locator('.tag-chip')).toHaveText(['#工作', '#本周'])
  expect(harness.errors).toEqual([])
})

test('inline progress slider updates directly, changes color bands, and survives keyboard edits', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()
  await addTask(page, '进度滑块')

  const card = () => page.locator('.task-card', { hasText: '进度滑块' }).first()
  const slider = () => card().locator('.task-progress-slider')
  const badge = () => card().locator('.progress-value')
  const storedTask = async () => (await harness.getStoredState()).tasks.find((task) => task.title === '进度滑块')

  // 0% → zero band.
  await expect(slider()).toHaveAttribute('data-band', 'zero')
  await expect(slider()).toHaveAttribute('aria-valuetext', '0%（未开始）')
  await expect(badge()).toHaveText('0%')
  await expect(badge()).toHaveAttribute('data-band', 'zero')

  // Real pointer drag on the range thumb persists immediately as a low-band value.
  const box = await slider().boundingBox()
  const centerY = box.y + box.height / 2
  await page.mouse.move(box.x + 8, centerY)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.2, centerY, { steps: 8 })
  await page.mouse.up()
  await expect(slider()).toHaveAttribute('data-band', 'low')
  await expect(slider()).toHaveAttribute('step', '5')
  const draggedValue = Number(await slider().inputValue())
  expect(draggedValue).toBeGreaterThan(0)
  expect(draggedValue).toBeLessThanOrEqual(30)
  expect(draggedValue % 5).toBe(0)
  expect(await storedTask()).toMatchObject({ progress: draggedValue, completed: false })

  // 1–30 → low band.
  await setRangeValue(slider(), 25)
  await expect(slider()).toHaveAttribute('data-band', 'low')
  await expect(slider()).toHaveAttribute('aria-valuetext', '25%（起步）')
  await expect(badge()).toHaveText('25%')
  await expect(badge()).toHaveAttribute('data-band', 'low')
  expect(await storedTask()).toMatchObject({ progress: 25, completed: false })
  await expect(slider()).toBeVisible()

  // 31–70 → mid band.
  await setRangeValue(slider(), 45)
  await expect(slider()).toHaveAttribute('data-band', 'mid')
  await expect(badge()).toHaveAttribute('data-band', 'mid')
  expect(await storedTask()).toMatchObject({ progress: 45, completed: false })

  // 71–99 → high band.
  await setRangeValue(slider(), 85)
  await expect(slider()).toHaveAttribute('data-band', 'high')
  await expect(slider()).toHaveAttribute('aria-valuetext', '85%（接近完成）')
  await expect(badge()).toHaveText('85%')
  await expect(badge()).toHaveAttribute('data-band', 'high')
  expect(await storedTask()).toMatchObject({ progress: 85, completed: false })

  // 100 → done band and automatic completion.
  await setRangeValue(slider(), 100)
  await expect(slider()).toHaveAttribute('data-band', 'done')
  await expect(badge()).toHaveText('100%')
  await expect(badge()).toHaveAttribute('data-band', 'done')
  await expect(card()).toHaveClass(/is-completed/)
  await expect(card().locator('.task-check')).toBeChecked()
  expect(await storedTask()).toMatchObject({ progress: 100, completed: true })

  // Lowering back to 0 reopens the task and switches back to the zero band.
  await setRangeValue(slider(), 0)
  await expect(slider()).toHaveAttribute('data-band', 'zero')
  await expect(card()).not.toHaveClass(/is-completed/)
  await expect(card().locator('.task-check')).not.toBeChecked()
  expect(await storedTask()).toMatchObject({ progress: 0, completed: false })

  // Keyboard: End → 100 (done), focus stays on the re-rendered slider; Home → 0.
  await slider().focus()
  await page.keyboard.press('End')
  await expect(slider()).toHaveValue('100')
  await expect(slider()).toHaveAttribute('data-band', 'done')
  await expect(slider()).toBeFocused()
  await expect(card().locator('.task-check')).toBeChecked()
  expect(await storedTask()).toMatchObject({ progress: 100, completed: true })

  await page.keyboard.press('Home')
  await expect(slider()).toHaveValue('0')
  await expect(slider()).toHaveAttribute('data-band', 'zero')
  await expect(slider()).toBeFocused()
  expect(await storedTask()).toMatchObject({ progress: 0, completed: false })

  // Arrow keys step by 5 percentage points as well.
  await page.keyboard.press('ArrowRight')
  await expect(slider()).toHaveValue('5')
  await expect(badge()).toHaveText('5%')
  await expect(slider()).toBeFocused()
  expect(await storedTask()).toMatchObject({ progress: 5, completed: false })

  // The percentage badge still opens the precise edit dialog.
  await badge().click()
  await expect(page.locator('#task-dialog[open]')).toBeVisible()
  await page.locator('#task-dialog [data-close-dialog="task-dialog"]').first().click()
  expect(harness.errors).toEqual([])
})

test('searches title and notes, combines filters, and clears them in one click', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()

  await addTask(page, '写方案')
  await openTaskEditor(page, '写方案')
  await pickOption(page, 'task-priority', 'high')
  await page.locator('#task-tags').fill('sync, docs')
  await page.locator('#task-notes').fill('涉及 DataRoost 冲突处理')
  await page.locator('#task-save-btn').click()

  await addTask(page, '买咖啡')
  await openTaskEditor(page, '买咖啡')
  await page.locator('#task-tags').fill('life')
  await page.locator('#task-notes').fill('周末采购')
  await page.locator('#task-save-btn').click()
  const coffeeCard = page.locator('.task-card', { hasText: '买咖啡' })
  await coffeeCard.locator('.task-check').check()
  await coffeeCard.getByRole('button', { name: '挂起', exact: true }).click()

  await addTask(page, '整理资料')
  await openTaskEditor(page, '整理资料')
  await page.locator('#task-tags').fill('sync')
  await page.locator('#task-save-btn').click()
  await page.locator('.task-card', { hasText: '整理资料' }).getByRole('button', { name: '归档', exact: true }).click()

  // Default hides the archived task. Manual order puts the first-created task ahead of the second.
  await expect(page.locator('.task-title')).toHaveText(['写方案', '买咖啡'])

  // Keyword search matches notes (case-insensitive) in real time.
  await page.locator('#task-search').fill('dataroost')
  await expect(page.locator('.task-title')).toHaveText(['写方案'])
  await expect(page.locator('#filter-clear-btn')).toBeVisible()
  await page.locator('#task-search').fill('周末')
  await expect(page.locator('.task-title')).toHaveText(['买咖啡'])

  // One click clears the query and all filters.
  await page.locator('#filter-clear-btn').click()
  await expect(page.locator('#task-search')).toHaveValue('')
  await expect(page.locator('.task-title')).toHaveText(['写方案', '买咖啡'])

  await page.locator('#filter-toggle').click()
  await pickOption(page, 'filter-completion', 'completed')
  await expect(page.locator('.task-title')).toHaveText(['买咖啡'])
  await pickOption(page, 'filter-suspension', 'suspended')
  await expect(page.locator('.task-title')).toHaveText(['买咖啡'])
  await pickOption(page, 'filter-priority', 'high')
  await expect(page.locator('.task-title')).toHaveCount(0)
  await expect(page.locator('#task-empty')).toContainText('没有匹配当前筛选的任务')
  await expect(page.locator('#filter-badge')).toHaveText('3')

  await page.locator('#filter-panel-clear').click()
  await pickOption(page, 'filter-archive', 'archived')
  await page.locator('#filter-tags .tag-option', { hasText: '#sync' }).locator('input').check()
  await expect(page.locator('.task-title')).toHaveText(['整理资料'])
  await pickOption(page, 'filter-archive', 'all')
  await page.locator('#filter-tags .tag-option', { hasText: '#docs' }).locator('input').check()
  await expect(page.locator('.task-title')).toHaveText(['写方案'])
  await expect(page.locator('#filter-badge')).toHaveText('2')

  // Removing a filter chip updates results immediately.
  await page.locator('#active-filters .chip', { hasText: '归档：全部' }).getByRole('button').click()
  await expect(page.locator('.task-title')).toHaveText(['写方案'])
  await page.locator('#filter-clear-btn').click()
  await expect(page.locator('.task-title')).toHaveText(['写方案', '买咖啡'])

  // Custom select keyboard interaction: Enter opens, arrows move, Enter selects,
  // Escape closes without changing the value.
  const priorityButton = page.locator('#filter-priority-button')
  await priorityButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#filter-priority-options')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator('#filter-priority-options')).toBeHidden()
  await expect(page.locator('#filter-priority')).toHaveValue('high')
  await expect(page.locator('.task-title')).toHaveText(['写方案'])
  await priorityButton.focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('#filter-priority-options')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('#filter-priority-options')).toBeHidden()
  await expect(page.locator('#filter-priority')).toHaveValue('high')
  await page.locator('#filter-clear-btn').click()
  await expect(page.locator('.task-title')).toHaveText(['写方案', '买咖啡'])

  // Search does not modify stored task data.
  const stored = await harness.getStoredState()
  expect(stored.tasks.find((task) => task.title === '写方案').notes).toBe('涉及 DataRoost 冲突处理')
  expect(harness.errors).toEqual([])
})

test('reorders lists by drag and persists order; options default priority affects new tasks', async () => {
  harness = await ExtensionHarness.launch()
  const options = await harness.openOptions()
  const manifestInfo = await harness.serviceWorker.evaluate(() => {
    const manifest = chrome.runtime.getManifest()
    return { name: manifest.name, title: manifest.action.default_title, version: manifest.version }
  })
  expect(manifestInfo.name).toBe('Work Todo')
  expect(manifestInfo.title).toBe('Work Todo')
  await expect(options).toHaveTitle('Work Todo · 设置')
  await expect(options.locator('.eyebrow')).toHaveText('Work Todo')
  await expect(options.locator('#version-badge')).toHaveText(`版本 ${manifestInfo.version}`)
  await expect(options.locator('#version-text')).toHaveText(`Work Todo v${manifestInfo.version}`)

  // Every settings block lives in its own accessible tab; only the selected panel is visible.
  await expect(options.getByRole('tab')).toHaveCount(4)
  await expect(options.locator('#tab-preferences')).toHaveAttribute('aria-selected', 'true')
  await expect(options.locator('#panel-preferences')).toBeVisible()
  await expect(options.locator('#panel-backup')).toBeHidden()
  await expect(options.locator('#panel-sync')).toBeHidden()
  await expect(options.locator('#panel-connection')).toBeHidden()
  await expect(options.locator('#conflicts-title')).toBeHidden()

  // The periodic sync interval is a custom dropdown with fixed 1/5/15/30/60 minute options.
  await openOptionsTab(options, 'connection')
  const intervalButton = options.locator('#interval-button')
  await expect(intervalButton).toContainText('1 分钟')
  await intervalButton.click()
  const intervalOptions = options.locator('#interval-options [role="option"]')
  await expect(intervalOptions).toHaveText(['1 分钟', '5 分钟', '15 分钟', '30 分钟', '60 分钟'])
  await intervalOptions.nth(2).click()
  await expect(options.locator('#interval-options')).toBeHidden()
  await expect(intervalButton).toContainText('15 分钟')
  await expect(options.locator('#interval')).toHaveValue('15')

  // Metric tiles reserve wider columns for full timestamps (with seconds) than for counters.
  await openOptionsTab(options, 'sync')
  await expect(options.locator('#conflicts-title')).toBeVisible()
  const statusLayout = await options.evaluate(() => {
    const sync = document.querySelector('#status-last-sync')
    const timer = document.querySelector('#status-last-timer')
    const timerCount = document.querySelector('#status-timer-big')
    const sample = '2026-12-26 19:52:08'
    sync.textContent = sample
    timer.textContent = sample
    const fits = (node) => node.scrollWidth <= node.clientWidth + 1
    return {
      syncFits: fits(sync),
      timerFits: fits(timer),
      syncOverflow: getComputedStyle(sync).overflow,
      timerOverflow: getComputedStyle(timer).overflow,
      syncTileWiderThanCounter: sync.parentElement.getBoundingClientRect().width > timerCount.parentElement.getBoundingClientRect().width,
      timerTileWiderThanCounter: timer.parentElement.getBoundingClientRect().width > timerCount.parentElement.getBoundingClientRect().width,
    }
  })
  expect(statusLayout).toEqual({
    syncFits: true,
    timerFits: true,
    syncOverflow: 'visible',
    timerOverflow: 'visible',
    syncTileWiderThanCounter: true,
    timerTileWiderThanCounter: true,
  })

  // The status console exposes diagnostic context and "刷新状态" re-reads the snapshot.
  await expect(options.locator('#sync-console')).toContainText('状态：未配置同步')
  await expect(options.locator('#sync-console')).toContainText('alarm 未创建')
  await expect(options.locator('#refresh-status-btn')).toBeEnabled()
  await options.locator('#refresh-status-btn').click()
  await expect(options.locator('#toast')).toContainText('同步状态已刷新')

  await openOptionsTab(options, 'preferences')
  await pickOption(options, 'default-priority', 'high')
  await expect(options.locator('#toast')).toContainText('默认优先级已保存')

  // Tabs support roving focus and arrow/Home/End keyboard navigation.
  await options.locator('#tab-preferences').focus()
  await options.keyboard.press('ArrowRight')
  await expect(options.locator('#tab-backup')).toHaveAttribute('aria-selected', 'true')
  await expect(options.locator('#tab-backup')).toBeFocused()
  await expect(options.locator('#panel-backup')).toBeVisible()
  await options.keyboard.press('End')
  await expect(options.locator('#tab-connection')).toHaveAttribute('aria-selected', 'true')
  await options.keyboard.press('Home')
  await expect(options.locator('#tab-preferences')).toHaveAttribute('aria-selected', 'true')
  await expect(options.locator('#panel-preferences')).toBeVisible()

  // Hash deep links open the matching tab directly.
  const optionsBaseUrl = options.url().split('#')[0]
  await options.goto(`${optionsBaseUrl}#connection`)
  await expect(options.locator('#tab-connection')).toHaveAttribute('aria-selected', 'true')
  await expect(options.locator('#panel-connection')).toBeVisible()
  await options.goto(optionsBaseUrl)
  await expect(options.locator('#tab-preferences')).toHaveAttribute('aria-selected', 'true')

  const page = await harness.openPopup()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('工作')
  await page.locator('#list-form button[type="submit"]').click()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('生活')
  await page.locator('#list-form button[type="submit"]').click()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('稍后')
  await page.locator('#list-form button[type="submit"]').click()
  await expect(page.locator('.list-name')).toHaveText(['工作', '生活', '稍后'])

  await addTask(page, '高优先级默认任务')
  await expect(page.locator('.task-card .pill-high')).toBeVisible()
  expect((await harness.getStoredState()).tasks[0].priority).toBe('high')

  // Drag "稍后" above "工作".
  const later = page.locator('.list-item', { hasText: '稍后' })
  const work = page.locator('.list-item', { hasText: '工作' })
  await later.locator('.drag-handle').dragTo(work, { targetPosition: { x: 40, y: 3 } })
  await expect(page.locator('.list-name')).toHaveText(['稍后', '工作', '生活'])
  await page.close()

  const reopened = await harness.openPopup()
  await expect(reopened.locator('.list-name')).toHaveText(['稍后', '工作', '生活'])
  const stored = await harness.getStoredState()
  const activeOrder = stored.lists
    .filter((list) => !list.deletedAt)
    .sort((a, b) => a.order - b.order)
    .map((list) => list.name)
  expect(activeOrder).toEqual(['稍后', '工作', '生活'])

  // Keyboard reorder on the list handle works as an accessible alternative.
  await reopened.locator('.list-item', { hasText: '生活' }).locator('.drag-handle').focus()
  await reopened.keyboard.press('Alt+ArrowUp')
  await expect(reopened.locator('.list-name')).toHaveText(['稍后', '生活', '工作'])
  expect(harness.errors).toEqual([])
})

test('popup display name defaults to 工作待办 and can be configured from options', async () => {
  harness = await ExtensionHarness.launch()
  let popup = await harness.openPopup()
  await expect(popup.locator('#brand-name')).toHaveText('工作待办')
  await expect(popup).toHaveTitle('工作待办')

  const options = await harness.openOptions()
  await expect(options.locator('#project-name')).toHaveValue('工作待办')

  // Both preference controls share one row and two equal columns.
  const prefLayout = await options.evaluate(() => {
    const priority = document.querySelector('.pref-grid .pref-item').getBoundingClientRect()
    const name = document.querySelector('#project-name-form').getBoundingClientRect()
    return {
      sameRow: Math.abs(priority.top - name.top) <= 1,
      nameOnRight: name.left >= priority.right + 10,
      equalWidths: Math.abs(priority.width - name.width) <= 1,
    }
  })
  expect(prefLayout).toEqual({ sameRow: true, nameOnRight: true, equalWidths: true })

  // Empty names are rejected inline and keep focus on the field.
  await options.locator('#project-name').fill('   ')
  await options.locator('#save-project-name-btn').click()
  await expect(options.locator('#project-name-error')).toHaveText('显示名称不能为空')
  await expect(options.locator('#project-name')).toBeFocused()

  // Whitespace is trimmed/collapsed, saved as a KV setting, and broadcast live to the open popup.
  await options.locator('#project-name').fill('  我的   工作台  ')
  await options.locator('#save-project-name-btn').click()
  await expect(options.locator('#toast')).toContainText('Popup 显示名称已保存')
  await expect(options.locator('#project-name-error')).toBeHidden()
  await expect(options.locator('#project-name')).toHaveValue('我的 工作台')
  await expect(popup.locator('#brand-name')).toHaveText('我的 工作台')
  await expect(popup).toHaveTitle('我的 工作台')
  expect((await harness.getStoredState()).settings.projectName).toBe('我的 工作台')

  // Reopening both pages keeps the configured name.
  await popup.close()
  await options.close()
  popup = await harness.openPopup()
  await expect(popup.locator('#brand-name')).toHaveText('我的 工作台')
  const reopenedOptions = await harness.openOptions()
  await expect(reopenedOptions.locator('#project-name')).toHaveValue('我的 工作台')
  expect(harness.errors).toEqual([])
})

test('exports whole data as JSON and restores it by confirmed import without DataRoost', async () => {
  harness = await ExtensionHarness.launch()
  const options = await harness.openOptions()
  const popup = await harness.openPopup()

  // Build representative data: list, progress/tags/notes, completed task, archived task, settings.
  await addTask(popup, '保留任务')
  await openTaskEditor(popup, '保留任务')
  await popup.locator('#task-tags').fill('备份, 重要')
  await popup.locator('#task-notes').fill('需要完整往返的备注')
  await popup.locator('#task-progress-number').fill('40')
  await popup.locator('#task-save-btn').click()
  await expect(popup.locator('#task-dialog')).not.toHaveAttribute('open', '')
  await addTask(popup, '已完成任务')
  await popup.locator('.task-card', { hasText: '已完成任务' }).locator('.task-check').check()
  await addTask(popup, '已归档任务')
  await popup.locator('.task-card', { hasText: '已归档任务' }).getByRole('button', { name: '归档', exact: true }).click()

  await options.locator('#project-name').fill('备份工作台')
  await options.locator('#save-project-name-btn').click()
  await expect(options.locator('#toast')).toContainText('Popup 显示名称已保存')
  await pickOption(options, 'default-priority', 'high')
  await expect(options.locator('#toast')).toContainText('默认优先级已保存')
  await expect(popup.locator('#brand-name')).toHaveText('备份工作台')
  await openOptionsTab(options, 'backup')
  await expect(options.locator('#backup-summary')).toHaveText(
    '当前数据：1 个列表（已删除 0 个）、3 个任务（已归档 1 个）。',
  )

  // Export all business data as a JSON download.
  const downloadPromise = options.waitForEvent('download')
  await options.locator('#export-json-btn').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^ext-work-todo-backup-\d{4}-\d{2}-\d{2}\.json$/)
  const backupText = fs.readFileSync(await download.path(), 'utf8')
  const backup = JSON.parse(backupText)
  expect(backup.format).toBe('ext-work-todo-backup')
  expect(backup.schemaVersion).toBe(1)
  expect(backup.app.name).toBe('Work Todo')
  expect(backup.data.lists).toHaveLength(1)
  expect(backup.data.tasks).toHaveLength(3)
  expect(backup.data.settings).toEqual({ defaultPriority: 'high', projectName: '备份工作台' })
  const exportedTitles = backup.data.tasks.map((task) => task.title).sort()
  expect(exportedTitles).toEqual(['保留任务', '已完成任务', '已归档任务'].sort())
  for (const forbidden of ['pendingOps', 'conflicts', 'issues', 'dataroost', 'token']) {
    expect(backupText.includes(forbidden)).toBe(false)
  }
  const exportedRetained = backup.data.tasks.find((task) => task.title === '保留任务')
  expect(exportedRetained).toMatchObject({ progress: 40, notes: '需要完整往返的备注', tags: ['备份', '重要'] })

  // Mutate current data, then import the backup file and confirm replacement.
  await addTask(popup, '导入前临时任务')
  await expect(options.locator('#backup-summary')).toHaveText(
    '当前数据：1 个列表（已删除 0 个）、4 个任务（已归档 1 个）。',
  )
  await options.locator('#import-json-input').setInputFiles({
    name: 'ext-work-todo-backup-2026-12-26.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupText),
  })
  await expect(options.locator('#import-json-dialog')).toBeVisible()
  const dialogText = await options.locator('#import-json-summary').textContent()
  expect(dialogText).toContain('将导入：1 个列表（已删除 0 个）、3 个任务（已归档 1 个）、2 项设置。')
  expect(dialogText).toContain('当前数据：1 个列表、4 个任务；确认后将被替换。')
  await options.locator('#import-json-confirm').click()
  await expect(options.locator('#import-json-dialog')).not.toHaveAttribute('open', '')
  await expect(options.locator('#toast')).toContainText('已导入 1 个列表、3 个任务')
  await expect(options.locator('#backup-summary')).toHaveText(
    '当前数据：1 个列表（已删除 0 个）、3 个任务（已归档 1 个）。',
  )

  // The open popup updates live and the stored state exactly matches the backup.
  await expect(popup.locator('#brand-name')).toHaveText('备份工作台')
  await expect(popup.locator('.task-title', { hasText: '导入前临时任务' })).toHaveCount(0)
  await expect(popup.locator('.task-title', { hasText: '保留任务' })).toBeVisible()
  let stored = await harness.getStoredState()
  expect(stored.tasks.map((task) => task.title).sort()).toEqual(['保留任务', '已完成任务', '已归档任务'].sort())
  expect(stored.tasks.find((task) => task.title === '保留任务')).toMatchObject({
    progress: 40,
    completed: false,
    notes: '需要完整往返的备注',
    tags: ['备份', '重要'],
  })
  expect(stored.tasks.find((task) => task.title === '已完成任务')).toMatchObject({ progress: 100, completed: true })
  expect(stored.tasks.find((task) => task.title === '已归档任务')).toMatchObject({ archived: true })
  expect(stored.settings).toEqual({ defaultPriority: 'high', projectName: '备份工作台' })

  // Invalid files are rejected before any confirmation and leave data untouched.
  await options.locator('#import-json-input').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"format":"wrong","schemaVersion":1,"data":{}}'),
  })
  await expect(options.locator('#backup-error')).toContainText('不是有效的 ext-work-todo 备份文件')
  await expect(options.locator('#import-json-dialog')).not.toHaveAttribute('open', '')
  stored = await harness.getStoredState()
  expect(stored.tasks).toHaveLength(3)
  expect(harness.errors).toEqual([])
})

test('archive management supports search, list filter, restore targets, bulk actions, deletion, and CSV export', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()

  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('工作')
  await page.locator('#list-form button[type="submit"]').click()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('生活')
  await page.locator('#list-form button[type="submit"]').click()

  const work = page.locator('.list-item', { hasText: '工作' }).first()
  await work.locator('.list-select').click()
  for (const title of ['归档 A', '归档 B', '归档 C']) {
    await addTask(page, title)
  }
  for (const title of ['归档 A', '归档 B', '归档 C']) {
    await page.locator('.task-card', { hasText: title }).getByRole('button', { name: '归档', exact: true }).click()
  }
  await page.locator('.list-item', { hasText: '生活' }).first().locator('.list-select').click()
  await addTask(page, '归档 E')
  await page.locator('.task-card', { hasText: '归档 E' }).getByRole('button', { name: '归档', exact: true }).click()
  await expect(page.locator('#tab-archive-count')).toHaveText('4')

  await page.getByRole('tab', { name: /已归档/ }).click()
  // The inline list filter must be visibly bounded against the page background.
  const archiveFilterStyle = await page.evaluate(() => {
    const button = document.querySelector('#archive-list-filter-button')
    const style = getComputedStyle(button)
    return {
      background: style.backgroundColor,
      borderColor: style.borderTopColor,
      borderWidth: style.borderTopWidth,
    }
  })
  expect(archiveFilterStyle.background).toBe('rgb(255, 255, 255)')
  expect(archiveFilterStyle.borderColor).toBe('rgb(229, 232, 240)')
  expect(archiveFilterStyle.borderWidth).toBe('1px')
  await expect(page.locator('.archive-row')).toHaveCount(4)
  await expect(page.locator('#archive-count')).toContainText('共 4 条归档任务')

  // Search archived tasks by title and notes.
  await page.locator('#archive-search').fill('归档 B')
  await expect(page.locator('.archive-row')).toHaveCount(1)
  await expect(page.locator('.archive-title')).toHaveText(['归档 B'])
  await page.locator('#archive-search').fill('')

  // Filter by list, restore one row into an explicit target list.
  await pickOption(page, 'archive-list-filter', '工作', { byLabel: true })
  await expect(page.locator('.archive-row')).toHaveCount(3)
  await pickOption(page, 'archive-restore-target', '生活', { byLabel: true })
  await page.locator('.archive-row', { hasText: '归档 A' }).getByRole('button', { name: '还原' }).click()
  await expect(page.locator('.archive-row')).toHaveCount(2)
  let stored = await harness.getStoredState()
  const lifeId = stored.lists.find((list) => list.name === '生活' && !list.deletedAt).id
  expect(stored.tasks.find((task) => task.title === '归档 A')).toMatchObject({ archived: false, listId: lifeId })

  // Bulk restore the remaining visible work tasks back to their original list.
  await pickOption(page, 'archive-restore-target', '原列表（不可用时回默认）', { byLabel: true })
  await page.locator('#archive-select-all').check()
  await expect(page.locator('#archive-bulk-restore')).toBeEnabled()
  await page.locator('#archive-bulk-restore').click()
  await expect(page.locator('.archive-row')).toHaveCount(0)
  await expect(page.locator('#tab-archive-count')).toHaveText('1')
  stored = await harness.getStoredState()
  const workId = stored.lists.find((list) => list.name === '工作' && !list.deletedAt).id
  expect(stored.tasks.find((task) => task.title === '归档 B')).toMatchObject({ archived: false, listId: workId })
  expect(stored.tasks.find((task) => task.title === '归档 C')).toMatchObject({ archived: false, listId: workId })

  // Export the currently filtered archive result as CSV.
  await pickOption(page, 'archive-list-filter', '生活', { byLabel: true })
  await expect(page.locator('.archive-row')).toHaveCount(1)
  const downloadPromise = page.waitForEvent('download')
  await page.locator('#archive-export-btn').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^ext-work-todo-archived-\d{4}-\d{2}-\d{2}\.csv$/)
  const filePath = await download.path()
  const csv = fs.readFileSync(filePath, 'utf8')
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  expect(csv).toContain('标题,所属列表,优先级,截止日期,进度(%),标签,备注,挂起,创建时间,更新时间,归档时间')
  expect(csv).toContain('归档 E')
  expect(csv).toContain('生活')
  expect(csv).not.toContain('归档 B')

  // Permanently delete the last archived task after confirmation.
  await pickOption(page, 'archive-list-filter', '全部列表', { byLabel: true })
  await page.locator('.archive-row', { hasText: '归档 E' }).locator('input[type="checkbox"]').check()
  await page.locator('#archive-bulk-delete').click()
  await expect(page.locator('#confirm-dialog')).toBeVisible()
  await page.locator('#confirm-ok').click()
  await expect(page.locator('#tab-archive-count')).toHaveText('0')
  await expect(page.locator('#archive-empty')).toContainText('还没有归档任务')
  stored = await harness.getStoredState()
  expect(stored.tasks.some((task) => task.title === '归档 E')).toBe(false)

  // Restored tasks are visible in their lists again.
  await page.getByRole('tab', { name: /^任务/ }).click()
  await page.locator('.list-item', { hasText: '工作' }).first().locator('.list-select').click()
  await expect(page.locator('.task-title')).toHaveText(['归档 C', '归档 B'])
  expect(harness.errors).toEqual([])
})

test('weekly report groups active tasks, excludes archived and suspended, supports edit, regenerate, and copy', async () => {
  harness = await ExtensionHarness.launch()
  const page = await harness.openPopup()

  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('工作')
  await page.locator('#list-form button[type="submit"]').click()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('生活')
  await page.locator('#list-form button[type="submit"]').click()
  await page.locator('#add-list-btn').click()
  await page.locator('#list-name').fill('空列表')
  await page.locator('#list-form button[type="submit"]').click()

  await page.locator('.list-item', { hasText: '工作' }).first().locator('.list-select').click()
  await addTask(page, '任务甲')
  await openTaskEditor(page, '任务甲')
  await page.locator('#task-progress-number').fill('60')
  await page.locator('#task-save-btn').click()
  await addTask(page, '任务乙')
  await page.locator('.task-card', { hasText: '任务乙' }).locator('.task-check').check()
  await addTask(page, '挂起任务')
  await page.locator('.task-card', { hasText: '挂起任务' }).getByRole('button', { name: '挂起', exact: true }).click()
  await addTask(page, '归档任务')
  await page.locator('.task-card', { hasText: '归档任务' }).getByRole('button', { name: '归档', exact: true }).click()

  await page.locator('.list-item', { hasText: '生活' }).first().locator('.list-select').click()
  await addTask(page, '买菜')
  await openTaskEditor(page, '买菜')
  await page.locator('#task-progress-number').fill('20')
  await page.locator('#task-save-btn').click()

  await page.getByRole('tab', { name: '周报' }).click()
  const report = page.locator('#report-text')
  // The report view fills the available height: footer/buttons sit at the bottom and the editor owns vertical scrolling.
  const reportLayout = await page.evaluate(() => {
    const view = document.querySelector('#view-report')
    const textarea = document.querySelector('#report-text')
    const foot = document.querySelector('.report-foot')
    const viewRect = view.getBoundingClientRect()
    const footRect = foot.getBoundingClientRect()
    const style = getComputedStyle(textarea)
    return {
      viewBottom: Math.round(viewRect.bottom),
      footBottom: Math.round(footRect.bottom),
      viewClientHeight: view.clientHeight,
      viewScrollHeight: view.scrollHeight,
      textareaHeight: Math.round(textarea.getBoundingClientRect().height),
      overflowY: style.overflowY,
      resize: style.resize,
    }
  })
  expect(reportLayout.viewScrollHeight).toBeLessThanOrEqual(reportLayout.viewClientHeight + 1)
  expect(reportLayout.viewBottom - reportLayout.footBottom).toBeLessThanOrEqual(2)
  expect(reportLayout.textareaHeight).toBeGreaterThan(300)
  expect(reportLayout.overflowY).toBe('auto')
  expect(reportLayout.resize).toBe('none')

  const expected = [
    '本周工作：',
    '1、工作',
    '  （1）任务甲 (60%)',
    '  （2）任务乙 (100%)',
    '2、生活',
    '  （1）买菜 (20%)',
  ].join('\n')
  await expect(report).toHaveValue(expected)

  // Manual edits are saved as a draft and survive reopening the popup.
  await report.fill(`${expected}\n\n手动补充：下周计划。`)
  await expect(page.locator('#report-status')).toContainText('草稿已保存')
  await page.close()

  const reopened = await harness.openPopup()
  await reopened.getByRole('tab', { name: '周报' }).click()
  await expect(reopened.locator('#report-text')).toHaveValue(`${expected}\n\n手动补充：下周计划。`)
  const stored = await harness.getStoredState()
  expect(stored.settings.reportDraft).toContain('手动补充：下周计划。')
  expect(typeof stored.settings.reportUpdatedAt).toBe('string')

  // Regenerate requires confirmation when manual edits would be overwritten.
  await reopened.locator('#report-regenerate-btn').click()
  await expect(reopened.locator('#confirm-dialog')).toBeVisible()
  await reopened.locator('#confirm-ok').click()
  await expect(reopened.locator('#report-text')).toHaveValue(expected)
  await expect(reopened.locator('#report-status')).toContainText('草稿已保存')

  // Copy success path with a stubbed clipboard (the page stays focused in headless Chromium).
  await reopened.evaluate(() => {
    window.__copied = null
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__copied = text } },
    })
  })
  await reopened.locator('#report-copy-btn').click()
  await expect(reopened.locator('#toast')).toContainText('已复制到剪贴板')
  expect(await reopened.evaluate(() => window.__copied)).toBe(expected)

  // Fallback path: clipboard API rejects and execCommand fails -> full text gets selected with guidance.
  await reopened.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('denied') } },
    })
    document.execCommand = () => false
  })
  await reopened.locator('#report-copy-btn').click()
  await expect(reopened.locator('#toast')).toContainText('已选中全部文本')
  const selection = await reopened.locator('#report-text').evaluate((node) => ({
    start: node.selectionStart,
    end: node.selectionEnd,
    length: node.value.length,
  }))
  expect(selection.start).toBe(0)
  expect(selection.end).toBe(selection.length)

  // Large report content scrolls inside the textarea without pushing the buttons out of view.
  const longReport = Array.from({ length: 90 }, (_, index) => `第 ${index + 1} 行：较长的周报内容用于验证滚动条 (${index + 1}%)`).join('\n')
  await reopened.locator('#report-text').fill(longReport)
  await expect(reopened.locator('#report-status')).toContainText('草稿已保存')
  const reportOverflow = await reopened.locator('#report-text').evaluate((node) => {
    const view = document.querySelector('#view-report')
    const foot = document.querySelector('.report-foot')
    return {
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      viewScrollHeight: view.scrollHeight,
      viewClientHeight: view.clientHeight,
      footBottom: Math.round(foot.getBoundingClientRect().bottom),
      viewBottom: Math.round(view.getBoundingClientRect().bottom),
    }
  })
  expect(reportOverflow.scrollHeight).toBeGreaterThan(reportOverflow.clientHeight)
  expect(reportOverflow.viewScrollHeight).toBeLessThanOrEqual(reportOverflow.viewClientHeight + 1)
  expect(reportOverflow.viewBottom - reportOverflow.footBottom).toBeLessThanOrEqual(2)
  expect(harness.errors).toEqual([])
})
