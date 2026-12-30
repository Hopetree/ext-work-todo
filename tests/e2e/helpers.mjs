import { chromium, expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export class ExtensionHarness {
  constructor(context, userDataDir, extensionId, serviceWorker) {
    this.context = context
    this.userDataDir = userDataDir
    this.extensionId = extensionId
    this.serviceWorker = serviceWorker
    this.errors = []
  }

  static async launch() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-work-todo-e2e-'))
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      acceptDownloads: true,
      args: [
        `--disable-extensions-except=${projectRoot}`,
        `--load-extension=${projectRoot}`,
      ],
    })
    const serviceWorker =
      context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 15_000 }))
    const extensionId = new URL(serviceWorker.url()).host
    const harness = new ExtensionHarness(context, userDataDir, extensionId, serviceWorker)
    // The extension opens its options page on install. Close it so each test controls its own pages.
    for (const page of context.pages()) {
      if (page.url().includes(`${extensionId}/options.html`)) await page.close()
    }
    return harness
  }

  _watch(page) {
    page.on('pageerror', (error) => this.errors.push(`pageerror: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') this.errors.push(`console.error: ${message.text()}`)
    })
    return page
  }

  async openPopup({ width = 780, height = 600 } = {}) {
    const page = await this.context.newPage()
    this._watch(page)
    await page.setViewportSize({ width, height })
    await page.goto(`chrome-extension://${this.extensionId}/popup.html`)
    await page.locator('#quick-add-input').waitFor()
    return page
  }

  async openOptions({ width = 1100, height = 900 } = {}) {
    const page = await this.context.newPage()
    this._watch(page)
    await page.setViewportSize({ width, height })
    await page.goto(`chrome-extension://${this.extensionId}/options.html`)
    await page.locator('#tab-preferences').waitFor()
    return page
  }

  async getStoredState() {
    return this.serviceWorker.evaluate(async () => {
      const key = 'ext-work-todo:state'
      const stored = await chrome.storage.local.get(key)
      return stored[key] || null
    })
  }

  async getLocalStorage(keys = null) {
    return this.serviceWorker.evaluate(async (requested) => chrome.storage.local.get(requested), keys)
  }

  async close() {
    await this.context.close()
    fs.rmSync(this.userDataDir, { recursive: true, force: true })
  }
}

export async function addTask(page, title) {
  const input = page.locator('#quick-add-input')
  await input.fill(title)
  await input.press('Enter')
  await page.locator('.task-card', { hasText: title }).first().waitFor()
}

/**
 * Pick an option from an enhanced select by its underlying value (tokens such
 * as "high", "completed", "archived") or by its visible label.
 */
export async function pickOption(page, selectId, target, { byLabel = false } = {}) {
  await page.locator(`#${selectId}-button`).click()
  const listbox = page.locator(`#${selectId}-options`)
  await expect(listbox).toBeVisible()
  const option = byLabel
    ? listbox.getByRole('option', { name: target, exact: true })
    : listbox.locator(`[role="option"][data-value="${target}"]`)
  await option.click()
  await expect(listbox).toBeHidden()
}

export async function setRangeValue(locator, value) {
  await locator.evaluate((node, next) => {
    node.value = String(next)
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}

export async function openTaskEditor(page, title) {
  const card = page.locator('.task-card', { hasText: title }).first()
  await card.locator('.task-title').click()
  await page.locator('#task-dialog[open]').waitFor()
}

export function todayLocalDateKey() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function localIsoDate(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function expectedFriday(now = new Date()) {
  const offsetFromMonday = (now.getDay() + 6) % 7
  return localIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetFromMonday + 4))
}

export function addDays(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number)
  return localIsoDate(new Date(year, month - 1, day + days))
}

export async function openOptionsTab(page, tab) {
  const button = page.locator(`#tab-${tab}`)
  await button.click()
  await expect(button).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator(`#panel-${tab}`)).toBeVisible()
}
