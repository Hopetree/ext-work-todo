import test from 'node:test'
import assert from 'node:assert/strict'
import {
  configFingerprint,
  ConfigError,
  DEFAULT_BASE_URL,
  DEFAULT_DATA_COLLECTION,
  DEFAULT_INTERVAL_MINUTES,
  DEFAULT_SETTINGS_COLLECTION,
  hostPermissionPattern,
  isConfigured,
  isDefaultBaseUrl,
  isInsecureRemoteBaseUrl,
  normalizeBaseUrl,
  normalizeStoredConfig,
  prepareConfigForSave,
  sanitizeConfigForUi,
  validateInterval,
  validateToken,
} from '../../src/config.js'

const TOKEN = 'dr_example_token-123'

test('base URL normalization accepts origin-only URLs and rejects paths, credentials, and bad schemes', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8654/'), 'http://127.0.0.1:8654')
  assert.equal(normalizeBaseUrl(' https://sync.example.test:8443 '), 'https://sync.example.test:8443')
  assert.equal(normalizeBaseUrl('http://[::1]:8654'), 'http://[::1]:8654')
  for (const value of [
    '',
    'ftp://example.test',
    'http://user:pass@example.test',
    'http://example.test/api',
    'http://example.test/?a=1',
    'http://example.test/#x',
    'not a url',
  ]) {
    assert.throws(
      () => normalizeBaseUrl(value),
      (error) => error instanceof ConfigError && error.code === 'invalid_base_url',
      value,
    )
  }
  assert.equal(hostPermissionPattern('http://127.0.0.1:8654/'), 'http://127.0.0.1:8654/*')
  assert.equal(isDefaultBaseUrl('http://127.0.0.1:8654/'), true)
  assert.equal(isDefaultBaseUrl('http://localhost:8654'), false)
  assert.equal(isInsecureRemoteBaseUrl('http://192.168.1.5:8654'), true)
  assert.equal(isInsecureRemoteBaseUrl('http://127.0.0.1:8654'), false)
  assert.equal(isInsecureRemoteBaseUrl('https://sync.example.test'), false)
})

test('token, collection, and interval validation', () => {
  assert.equal(validateToken(` ${TOKEN} `), TOKEN)
  assert.throws(() => validateToken('sk_123'), (error) => error.code === 'invalid_token')
  assert.throws(() => validateToken('dr_'), (error) => error.code === 'invalid_token')
  for (const allowed of [1, 5, 15, 30, 60]) {
    assert.equal(validateInterval(allowed), allowed)
    assert.equal(validateInterval(String(allowed)), allowed)
  }
  for (const invalid of [0, 0.5, 2, 12.5, 45, 61, 120, -1, '', 'abc', null, undefined, Number.NaN]) {
    assert.throws(
      () => validateInterval(invalid),
      (error) => error.code === 'invalid_interval',
      `expected ${String(invalid)} to be rejected`,
    )
  }
})

test('saving config validates values and preserves the existing token when the field is blank', () => {
  const existing = normalizeStoredConfig({
    baseUrl: DEFAULT_BASE_URL,
    token: TOKEN,
    dataCollection: DEFAULT_DATA_COLLECTION,
    settingsCollection: DEFAULT_SETTINGS_COLLECTION,
    intervalMinutes: 1,
  })
  const kept = prepareConfigForSave(
    { baseUrl: 'http://127.0.0.1:8654/ ', token: '', dataCollection: 'my.data', settingsCollection: 'my.settings', intervalMinutes: 5 },
    existing,
  )
  assert.equal(kept.token, TOKEN)
  assert.equal(kept.baseUrl, 'http://127.0.0.1:8654')
  assert.equal(kept.intervalMinutes, 5)
  assert.equal(
    prepareConfigForSave({ baseUrl: DEFAULT_BASE_URL, token: TOKEN, intervalMinutes: '15' }, null).intervalMinutes,
    15,
  )
  assert.throws(
    () => prepareConfigForSave({ baseUrl: DEFAULT_BASE_URL, token: TOKEN, intervalMinutes: 12.5 }, null),
    (error) => error.code === 'invalid_interval',
  )

  assert.throws(
    () => prepareConfigForSave({ baseUrl: DEFAULT_BASE_URL, token: '', intervalMinutes: 1 }, null),
    (error) => error.code === 'invalid_token',
  )
  assert.throws(
    () =>
      prepareConfigForSave({
        baseUrl: DEFAULT_BASE_URL,
        token: TOKEN,
        dataCollection: 'same.name',
        settingsCollection: 'same.name',
      }),
    (error) => error.code === 'invalid_collection',
  )
  assert.throws(
    () =>
      prepareConfigForSave({
        baseUrl: DEFAULT_BASE_URL,
        token: TOKEN,
        dataCollection: 'BadName',
        settingsCollection: 'ok.name',
      }),
    (error) => error.code === 'invalid_collection',
  )
})

test('stored config normalization is defensive and UI projection never includes the token', () => {
  assert.deepEqual(normalizeStoredConfig({}), {
    baseUrl: DEFAULT_BASE_URL,
    token: '',
    dataCollection: DEFAULT_DATA_COLLECTION,
    settingsCollection: DEFAULT_SETTINGS_COLLECTION,
    intervalMinutes: DEFAULT_INTERVAL_MINUTES,
  })
  const normalized = normalizeStoredConfig({ baseUrl: 'bad', token: 'bad', intervalMinutes: 999 })
  assert.equal(normalized.token, '')
  assert.equal(normalized.baseUrl, DEFAULT_BASE_URL)
  assert.equal(normalized.intervalMinutes, DEFAULT_INTERVAL_MINUTES)
  assert.equal(normalizeStoredConfig({ intervalMinutes: 15 }).intervalMinutes, 15)
  assert.equal(normalizeStoredConfig({ intervalMinutes: 60 }).intervalMinutes, 60)
  assert.equal(normalizeStoredConfig({ intervalMinutes: 12.5 }).intervalMinutes, DEFAULT_INTERVAL_MINUTES)
  assert.equal(normalizeStoredConfig({ intervalMinutes: 0.5 }).intervalMinutes, DEFAULT_INTERVAL_MINUTES)
  assert.equal(isConfigured(normalized), false)
  assert.throws(() => normalizeStoredConfig({}, { requireToken: true }), (error) => error.code === 'config_missing')

  const ui = sanitizeConfigForUi(normalized)
  assert.equal(ui.configured, false)
  assert.equal('token' in ui, false)
  assert.equal(JSON.stringify(ui).includes('dr_'), false)
})

test('connection identity fingerprint ignores token and interval, and changes with target', () => {
  const base = normalizeStoredConfig({
    baseUrl: DEFAULT_BASE_URL,
    token: TOKEN,
    dataCollection: DEFAULT_DATA_COLLECTION,
    settingsCollection: DEFAULT_SETTINGS_COLLECTION,
    intervalMinutes: 1,
  })
  const a = configFingerprint(base)
  const b = configFingerprint({ ...base, token: 'dr_another', intervalMinutes: 15 })
  const c = configFingerprint({ ...base, baseUrl: 'http://127.0.0.1:9654' })
  const d = configFingerprint({ ...base, dataCollection: 'ext-work-todo.other' })
  assert.match(a, /^[0-9a-f]{8}$/)
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.notEqual(a, d)
})
