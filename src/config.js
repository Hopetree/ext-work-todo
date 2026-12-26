export const DEFAULT_BASE_URL = 'http://127.0.0.1:8654'
export const DEFAULT_DATA_COLLECTION = 'ext-work-todo.data'
export const DEFAULT_SETTINGS_COLLECTION = 'ext-work-todo.settings'
export const DEFAULT_INTERVAL_MINUTES = 1
export const MIN_INTERVAL_MINUTES = 0.5
export const MAX_INTERVAL_MINUTES = 60
export const COLLECTION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const TOKEN_RE = /^dr_[A-Za-z0-9_-]+$/

export const STORAGE_KEYS = Object.freeze({
  state: 'ext-work-todo:state',
  config: 'ext-work-todo:dataroost:config',
  status: 'ext-work-todo:dataroost:status',
})

export class ConfigError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ConfigError'
    this.code = code
  }
}

function configError(code, message) {
  throw new ConfigError(code, message)
}

/**
 * Accepts an origin-only HTTP(S) URL (no path, query, fragment or credentials).
 * Returns the canonical URL without a trailing slash.
 */
export function normalizeBaseUrl(input) {
  if (typeof input !== 'string' || !input.trim()) {
    configError('invalid_base_url', '服务地址不能为空')
  }
  let url
  try {
    url = new URL(input.trim())
  } catch {
    configError('invalid_base_url', '服务地址必须是有效的 http:// 或 https:// URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    configError('invalid_base_url', '服务地址必须以 http:// 或 https:// 开头')
  }
  if (url.username || url.password) {
    configError('invalid_base_url', '服务地址不能包含用户名或密码')
  }
  if (url.search || url.hash || (url.pathname && url.pathname !== '/')) {
    configError('invalid_base_url', '服务地址只能是协议、主机和端口，不能包含路径、查询参数或片段')
  }
  return url.origin
}

export function hostPermissionPattern(baseUrl) {
  const origin = normalizeBaseUrl(baseUrl)
  return `${origin}/*`
}

export function isDefaultBaseUrl(baseUrl) {
  try {
    return normalizeBaseUrl(baseUrl) === DEFAULT_BASE_URL
  } catch {
    return false
  }
}

export function isInsecureRemoteBaseUrl(baseUrl) {
  try {
    const url = new URL(normalizeBaseUrl(baseUrl))
    if (url.protocol !== 'http:') return false
    const host = url.hostname.toLowerCase()
    return !(host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1')
  } catch {
    return false
  }
}

function validateCollection(value, label) {
  const collection = typeof value === 'string' ? value.trim() : ''
  if (!COLLECTION_RE.test(collection)) {
    configError(
      'invalid_collection',
      `${label}必须匹配 ^[a-z0-9][a-z0-9._-]{0,63}$（小写字母、数字、点、下划线、连字符）`,
    )
  }
  return collection
}

export function validateToken(token) {
  const value = typeof token === 'string' ? token.trim() : ''
  if (!TOKEN_RE.test(value)) {
    configError('invalid_token', 'Token 格式不正确，应为 dr_ 开头且仅包含字母、数字、下划线和连字符')
  }
  return value
}

export function isValidInterval(value) {
  if (value === '' || value === null || value === undefined) return false
  const interval = Number(value)
  return Number.isFinite(interval) && interval >= MIN_INTERVAL_MINUTES && interval <= MAX_INTERVAL_MINUTES
}

export function validateInterval(value) {
  if (!isValidInterval(value)) {
    configError(
      'invalid_interval',
      `周期同步间隔必须在 ${MIN_INTERVAL_MINUTES} 到 ${MAX_INTERVAL_MINUTES} 分钟之间（Chrome 最小 0.5 分钟）`,
    )
  }
  return Number(value)
}

/**
 * Normalizes a full stored config. A missing token is only allowed when
 * `requireToken` is false (used for reading the stored, unconfigured state).
 */
export function normalizeStoredConfig(input, { requireToken = false } = {}) {
  const raw = input && typeof input === 'object' ? input : {}
  let baseUrl = DEFAULT_BASE_URL
  let dataCollection = DEFAULT_DATA_COLLECTION
  let settingsCollection = DEFAULT_SETTINGS_COLLECTION
  let intervalMinutes = DEFAULT_INTERVAL_MINUTES
  let token = ''
  try {
    baseUrl = normalizeBaseUrl(raw.baseUrl ?? DEFAULT_BASE_URL)
  } catch {
    // Invalid persisted values fall back to safe defaults.
  }
  if (typeof raw.dataCollection === 'string' && COLLECTION_RE.test(raw.dataCollection)) {
    dataCollection = raw.dataCollection
  }
  if (typeof raw.settingsCollection === 'string' && COLLECTION_RE.test(raw.settingsCollection)) {
    settingsCollection = raw.settingsCollection
  }
  if (isValidInterval(raw.intervalMinutes)) {
    intervalMinutes = Number(raw.intervalMinutes)
  }
  if (typeof raw.token === 'string' && TOKEN_RE.test(raw.token.trim())) {
    token = raw.token.trim()
  }
  if (requireToken && !token) configError('config_missing', '尚未配置 DataRoost Token')
  return {
    baseUrl,
    token,
    dataCollection,
    settingsCollection,
    intervalMinutes,
  }
}

/**
 * Validates a config submitted from the options page. An empty token keeps
 * the previously stored token, so the secret never has to be sent back to UI.
 */
export function prepareConfigForSave(input, existing = null) {
  const raw = input && typeof input === 'object' ? input : {}
  const previous = existing && typeof existing === 'object' ? existing : {}
  const baseUrl = normalizeBaseUrl(raw.baseUrl ?? DEFAULT_BASE_URL)
  const tokenInput = typeof raw.token === 'string' ? raw.token.trim() : ''
  const token = tokenInput || (typeof previous.token === 'string' ? previous.token.trim() : '')
  if (!token) configError('invalid_token', '请输入 DataRoost 客户端 Token')
  validateToken(token)
  const dataCollection = validateCollection(raw.dataCollection ?? DEFAULT_DATA_COLLECTION, '数据集合名')
  const settingsCollection = validateCollection(
    raw.settingsCollection ?? DEFAULT_SETTINGS_COLLECTION,
    '设置集合名',
  )
  if (dataCollection === settingsCollection) {
    configError('invalid_collection', '数据集合与设置集合不能同名（两者模式不同）')
  }
  const intervalMinutes = validateInterval(raw.intervalMinutes ?? DEFAULT_INTERVAL_MINUTES)
  return { baseUrl, token, dataCollection, settingsCollection, intervalMinutes }
}

export function isConfigured(config) {
  return Boolean(
    config &&
      TOKEN_RE.test(config.token || '') &&
      COLLECTION_RE.test(config.dataCollection || '') &&
      COLLECTION_RE.test(config.settingsCollection || ''),
  )
}

export function configFingerprint(config) {
  const material = `${config.baseUrl}|${config.dataCollection}|${config.settingsCollection}`
  // FNV-1a 32-bit; this is a namespace separator, not a security primitive.
  let hash = 0x811c9dc5
  for (let index = 0; index < material.length; index += 1) {
    hash ^= material.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function sameConnectionTarget(a, b) {
  if (!a || !b) return false
  return (
    a.baseUrl === b.baseUrl &&
    a.dataCollection === b.dataCollection &&
    a.settingsCollection === b.settingsCollection
  )
}

export function sanitizeConfigForUi(config) {
  const normalized = normalizeStoredConfig(config)
  return {
    configured: isConfigured(normalized),
    baseUrl: normalized.baseUrl,
    dataCollection: normalized.dataCollection,
    settingsCollection: normalized.settingsCollection,
    intervalMinutes: normalized.intervalMinutes,
    hasToken: Boolean(normalized.token),
    defaultBaseUrl: DEFAULT_BASE_URL,
    isDefaultBaseUrl: isDefaultBaseUrl(normalized.baseUrl),
    insecureRemote: isInsecureRemoteBaseUrl(normalized.baseUrl),
  }
}
