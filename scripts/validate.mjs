#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const projectName = path.basename(root)
const extensionName = 'Work Todo'
const failures = []
const checks = []

function check(condition, message) {
  if (condition) checks.push(message)
  else failures.push(message)
}

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

function exists(relative) {
  return fs.existsSync(path.join(root, relative))
}

function walk(directory, predicate, base = directory) {
  const output = []
  if (!fs.existsSync(directory)) return output
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) output.push(...walk(full, predicate, base))
    else if (predicate(full)) output.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return output.sort()
}

function sha256(relative) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, relative))).digest('hex')
}

/* ------------------------------- Manifest ------------------------------- */

let manifest = null
try {
  manifest = JSON.parse(read('manifest.json'))
  check(true, 'manifest.json is valid JSON')
} catch (error) {
  check(false, `manifest.json must be valid JSON: ${error.message}`)
}

if (manifest) {
  check(manifest.manifest_version === 3, 'manifest_version is 3')
  check(manifest.name === extensionName, `manifest name is ${extensionName}`)
  check(manifest.action?.default_title === extensionName, `action default_title is ${extensionName}`)
  check(/^\d+\.\d+\.\d+$/.test(manifest.version || ''), 'manifest version is semver')
  check(typeof manifest.description === 'string' && manifest.description.length > 0, 'manifest has a description')
  check(
    JSON.stringify([...(manifest.permissions || [])].sort()) === JSON.stringify(['alarms', 'storage']),
    'permissions are limited to storage and alarms',
  )
  check(
    JSON.stringify(manifest.host_permissions) === JSON.stringify(['http://127.0.0.1:8654/*']),
    'static host_permissions contain only the default DataRoost origin',
  )
  check(
    JSON.stringify([...(manifest.optional_host_permissions || [])].sort()) ===
      JSON.stringify(['http://*/*', 'https://*/*']),
    'custom DataRoost origins are optional host permissions only',
  )
  check(manifest.background?.service_worker === 'background.js', 'background service worker is background.js')
  check(manifest.background?.type === 'module', 'background service worker is an ES module')
  check(manifest.action?.default_popup === 'popup.html', 'action popup is popup.html')
  check(manifest.options_page === 'options.html', 'options page is options.html')
  check(manifest.content_scripts === undefined, 'no content scripts are declared')
  const csp = manifest.content_security_policy?.extension_pages || ''
  check(csp.includes("script-src 'self'"), 'extension CSP restricts scripts to self')
  check(csp.includes("object-src 'self'"), 'extension CSP restricts object-src to self')
  check(!/unsafe-eval|unsafe-inline|https?:/.test(csp), 'extension CSP contains no unsafe or remote sources')

  for (const [size, file] of Object.entries(manifest.icons || {})) {
    check(exists(file), `icon ${size} (${file}) exists`)
    if (exists(file)) {
      const bytes = fs.readFileSync(path.join(root, file))
      check(
        bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        `icon ${size} is a PNG`,
      )
      check(
        bytes.readUInt32BE(16) === Number(size) && bytes.readUInt32BE(20) === Number(size),
        `icon ${size} has exact ${size}x${size} pixel dimensions`,
      )
    }
  }
  check(exists(manifest.background?.service_worker), 'background.js exists')
  check(exists(manifest.action?.default_popup), 'popup.html exists')
  check(exists(manifest.options_page), 'options.html exists')
}

/* --------------------------------- HTML --------------------------------- */

const htmlFiles = ['popup.html', 'options.html']
for (const file of htmlFiles) {
  if (!exists(file)) {
    check(false, `${file} exists`)
    continue
  }
  const html = read(file)
  check(!/<script\b(?![^>]*\bsrc=)[^>]*>/i.test(html), `${file} has no inline script tags`)
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  let scriptsValid = true
  for (const [, attrs, body] of scripts) {
    if (body.trim() !== '') scriptsValid = false
    const match = attrs.match(/\bsrc=["']([^"']+)["']/i)
    if (!match || /^(https?:)?\/\//i.test(match[1]) || !exists(match[1])) scriptsValid = false
  }
  check(scriptsValid && scripts.length > 0, `${file} loads only local, empty-body module scripts`)
  check(!/\son[a-z]+\s*=/i.test(html), `${file} has no inline event handler attributes`)
  check(!/<script\b[^>]*\bsrc=["']https?:/i.test(html), `${file} has no remote scripts`)
  for (const [, href] of html.matchAll(/\bhref=["']([^"'#]+)["']/gi)) {
    if (/^(https?:|mailto:)/i.test(href)) continue
    check(exists(href), `${file} linked local file exists: ${href}`)
  }
}

/* ------------------------------ Runtime JS ------------------------------ */

const appJs = [
  'background.js',
  'popup.js',
  'options.js',
  ...walk(path.join(root, 'src'), (full) => full.endsWith('.js'), root),
]
for (const relative of appJs) {
  check(exists(relative), `runtime script exists: ${relative}`)
  if (!exists(relative)) continue
  const source = read(relative)
  check(!/\beval\s*\(/.test(source), `${relative} has no eval`)
  check(!/\bnew\s+Function\b/.test(source), `${relative} has no new Function`)
  check(!/\bsetInterval\s*\(/.test(source), `${relative} has no setInterval`)
  check(!/\bimportScripts\s*\(/.test(source), `${relative} has no importScripts`)
  check(!/from\s+["']https?:/i.test(source) && !/import\s*\(\s*["']https?:/i.test(source), `${relative} imports no remote code`)
}

const vendorRelative = 'vendor/dataroost-sync.esm.js'
check(exists(vendorRelative), 'vendored DataRoost SDK exists')
if (exists(vendorRelative)) {
  const source = read(vendorRelative)
  check(sha256(vendorRelative) === 'ce2443612e74a58e20d10c00afc6722d18e222d5b7446c063f9e678dd07c55e5', 'vendored DataRoost SDK matches the pinned 0.2.0 artifact')
  check(!/\beval\s*\(/.test(source), 'vendored SDK has no eval')
  check(!/\bnew\s+Function\b/.test(source), 'vendored SDK has no new Function')
  check(!/from\s+["']https?:|import\s*\(\s*["']https?:/i.test(source), 'vendored SDK imports no remote code')
  check(exists('vendor/dataroost-sync.LICENSE'), 'vendored SDK ships its MIT license text')
  check(/MIT License/.test(read('vendor/dataroost-sync.LICENSE')), 'vendored SDK license is MIT')
}

// Popup and options must never instantiate the SDK or touch its storage directly.
const pageSources = ['popup.js', 'options.js', 'src/ui-shared.js'].filter(exists)
for (const relative of pageSources) {
  const source = read(relative)
  check(!/dataroost-sync/.test(source), `${relative} does not import the SDK`)
  check(
    !/\bcreateClient\b|\bcreateSyncedStorage\b|\bcreateExtensionSync\b|\bDataroostClient\b/.test(source),
    `${relative} does not create DataRoost clients`,
  )
}
check(/chrome\.runtime\.sendMessage/.test(read('src/ui-shared.js')), 'extension pages use chrome.runtime.sendMessage')
check(
  !/['"](?:syncCount|lastTimerTick)['"]/.test(read('background.js')),
  'background does not write or push legacy timer heartbeat keys',
)
check(/addEventListener\(['"]onMessage['"]/.test(read('background.js')) || /onMessage\.addListener/.test(read('background.js')), 'background handles runtime messages')
check(/chrome\.alarms\s*\.\s*onAlarm\.addListener/.test(read('background.js')), 'background registers chrome.alarms.onAlarm at top level')
check(/createClient\s*\(/.test(read('background.js')) && /createSyncedStorage\s*\(/.test(read('background.js')), 'SDK clients are created in the background worker')
check(!/dataroost-sync/.test(read('popup.html')) && !/dataroost-sync/.test(read('options.html')), 'pages do not reference the SDK bundle')

/* ------------------------------- Secrets -------------------------------- */

const ignoredDirectories = new Set(['node_modules', '.git', 'dist', 'test-results', 'playwright-report'])
const textExtensions = new Set(['.js', '.mjs', '.json', '.html', '.css', '.md', '.yml', '.yaml', '.py', '.txt', '.svg'])
function allTextFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoredDirectories.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) allTextFiles(full, acc)
    else if (textExtensions.has(path.extname(entry.name)) || entry.name === 'LICENSE') acc.push(full)
  }
  return acc
}
const secretPattern = /dr_[A-Za-z0-9_-]{30,}/
const leakedFiles = allTextFiles(root)
  .filter((file) => secretPattern.test(fs.readFileSync(file, 'utf8')))
  .map((file) => path.relative(root, file))
check(leakedFiles.length === 0, `no token-like secrets in the repository${leakedFiles.length ? `: ${leakedFiles.join(', ')}` : ''}`)

/* -------------------------------- Output -------------------------------- */

if (failures.length > 0) {
  console.error(`Validation failed (${failures.length}):`)
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}

console.log(`Validation passed: ${checks.length} checks`)
console.log(`  project: ${projectName} · ${extensionName} v${manifest?.version}`)
console.log('  manifest permissions: storage, alarms; host: default DataRoost origin; custom origins optional')
console.log('  runtime: no eval/new Function/setInterval, local scripts only, CSP self-only')
console.log('  SDK: vendored 0.2.0 checksum matched, MIT license present, background-only usage')
console.log('  secrets: no token-like values committed')
