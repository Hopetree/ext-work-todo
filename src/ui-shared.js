export const MSG = Object.freeze({
  snapshot: 'ext-work-todo:snapshot',
  getSnapshot: 'ext-work-todo:get-snapshot',
  command: 'ext-work-todo:command',
  saveConfig: 'ext-work-todo:dataroost:save-config',
  initialize: 'ext-work-todo:dataroost:initialize',
  syncNow: 'ext-work-todo:dataroost:sync-now',
  importConflict: 'ext-work-todo:dataroost:import-conflict',
  deleteConflict: 'ext-work-todo:dataroost:delete-conflict',
  retryFailed: 'ext-work-todo:dataroost:retry-failed',
})

export async function send(message) {
  let response
  try {
    response = await chrome.runtime.sendMessage(message)
  } catch (error) {
    const failure = new Error(error?.message || '无法连接扩展后台服务，请重新打开页面')
    failure.code = 'runtime_unavailable'
    throw failure
  }
  if (!response || response.ok !== true) {
    const failure = new Error(response?.error?.message || '操作失败')
    failure.code = response?.error?.code || 'error'
    throw failure
  }
  return response
}

export function sendCommand(command, payload = {}) {
  return send({ type: MSG.command, command, payload })
}

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'dataset') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue)
      }
    } else if (key === 'on') {
      for (const [eventName, handler] of Object.entries(value)) {
        if (typeof handler === 'function') node.addEventListener(eventName, handler)
      }
    } else if (key in node && key !== 'list' && key !== 'form') {
      try {
        node[key] = value
      } catch {
        node.setAttribute(key, value === true ? '' : String(value))
      }
    } else {
      node.setAttribute(key, value === true ? '' : String(value))
    }
  }
  appendChildren(node, children)
  return node
}

export function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) appendChildren(node, child)
    else if (child instanceof Node) node.appendChild(child)
    else node.appendChild(document.createTextNode(String(child)))
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild)
}

export function append(node, ...children) {
  appendChildren(node, children)
  return node
}

export function formatDateTime(value, withSeconds = false) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (part) => String(part).padStart(2, '0')
  const seconds = withSeconds ? `:${pad(date.getSeconds())}` : ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}${seconds}`
}

export function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (part) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function localDateKey(date = new Date()) {
  const pad = (part) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

let toastTimer = null

export function showToast(node, message, kind = 'info', duration = 2600) {
  if (!node) return
  node.textContent = message
  node.dataset.kind = kind
  node.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    node.hidden = true
  }, duration)
}
