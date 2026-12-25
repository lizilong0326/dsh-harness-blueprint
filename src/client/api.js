const API_BASE = 'harness-blueprint/api'

async function parseResponse(res) {
  let payload = null
  try {
    payload = await res.json()
  } catch {
    payload = null
  }
  if (!res.ok) {
    throw new Error(payload?.error || `请求失败（${res.status}）`)
  }
  return payload
}

export async function apiGet(path) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { accept: 'application/json' } })
  return parseResponse(res)
}

export async function apiPost(path, body = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  return parseResponse(res)
}

export async function apiPatch(path, body = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  return parseResponse(res)
}

export async function apiDelete(path) {
  const res = await fetch(`${API_BASE}${path}`, { method: 'DELETE', headers: { accept: 'application/json' } })
  return parseResponse(res)
}

export function artifactUrl(taskId, filename, download = false) {
  return `${API_BASE}/tasks/${encodeURIComponent(taskId)}/files/${encodeURIComponent(filename)}${download ? '?download=1' : ''}`
}

export function deliverableUrl(taskId, kind, download = false) {
  return `${API_BASE}/tasks/${encodeURIComponent(taskId)}/deliverables/${encodeURIComponent(kind)}${download ? '?download=1' : ''}`
}

export function handoffZipUrl(taskId, confirmSensitive = false, confirmToken = '') {
  const base = `${API_BASE}/tasks/${encodeURIComponent(taskId)}/handoff/zip`
  if (!confirmSensitive) return base
  const params = new URLSearchParams({ confirmSensitive: '1' })
  if (confirmToken) params.set('confirmToken', confirmToken)
  return `${base}?${params.toString()}`
}

export async function apiText(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error('文件读取失败。')
  return res.text()
}

export function subscribeEvents({ taskId, onEvent, onStatus }) {
  let es = null
  let closed = false
  let fallbackTimer = null
  let retryTimer = null
  let hadError = false

  const startFallback = () => {
    if (fallbackTimer || closed) return
    if (!taskId) {
      fallbackTimer = setInterval(() => {
        if (closed || document.hidden) return
        onEvent({ type: 'tasks:refresh' })
      }, 5000)
      return
    }
    fallbackTimer = setInterval(async () => {
      if (closed || document.hidden) return
      try {
        const task = await apiGet(`/tasks/${encodeURIComponent(taskId)}`)
        onEvent({ type: 'task:update', taskId, task })
      } catch { /* ignore transient poll failure */ }
    }, 2200)
  }

  const stopFallback = () => {
    if (fallbackTimer) {
      clearInterval(fallbackTimer)
      fallbackTimer = null
    }
  }

  const connect = () => {
    if (closed || typeof EventSource !== 'function') {
      startFallback()
      return
    }
    const qs = taskId ? `?taskId=${encodeURIComponent(taskId)}` : ''
    try {
      es = new EventSource(`${API_BASE}/events${qs}`)
    } catch {
      startFallback()
      return
    }
    es.onopen = () => {
      stopFallback()
      onStatus?.('open')
      if (hadError) {
        hadError = false
        // Re-sync snapshot immediately after reconnect so events missed during disconnect are never lost
        if (!taskId) {
          onEvent({ type: 'tasks:refresh' })
        } else {
          apiGet(`/tasks/${encodeURIComponent(taskId)}`)
            .then((task) => { if (!closed) onEvent({ type: 'task:update', taskId, task }) })
            .catch(() => {})
        }
      }
    }
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data)
        onEvent(parsed)
      } catch { /* ignore malformed frame */ }
    }
    es.onerror = () => {
      hadError = true
      onStatus?.('reconnecting')
      try { es?.close() } catch { /* ignore */ }
      es = null
      startFallback()
      if (!closed && !retryTimer) {
        retryTimer = setTimeout(() => {
          retryTimer = null
          connect()
        }, 4000)
      }
    }
  }

  connect()
  return () => {
    closed = true
    stopFallback()
    if (retryTimer) clearTimeout(retryTimer)
    try { es?.close() } catch { /* ignore */ }
  }
}

export function listDshWorkspaces(ctx) {
  try {
    const snap = ctx?.get?.('workspaces')?.list?.getSnapshot?.() || ctx?.workspaces?.list?.getSnapshot?.()
    return Array.isArray(snap?.items) ? snap.items.filter((w) => w?.path) : []
  } catch {
    return []
  }
}

export async function pickDirectory(ctx) {
  // 1. Electron desktop preload bridge
  const desktop = globalThis.__DSH_DIRECTORY_PICKER__
  if (desktop && typeof desktop.pick === 'function') {
    const picked = await desktop.pick()
    return { path: picked || null, supported: true }
  }
  // 2. Host workspace UI service (Web)
  const uiWs = ctx?.get?.('uiWorkspace') || ctx?.uiWorkspace
  if (uiWs && typeof uiWs.pickDirectory === 'function') {
    const picked = await uiWs.pickDirectory()
    return { path: picked || null, supported: true }
  }
  // 3. Plugin Host fallback delegating to ctx.directoryPicker
  try {
    const res = await apiPost('/pick-directory', {})
    return { path: res.path || null, supported: !res.unsupported }
  } catch {
    return { path: null, supported: false }
  }
}

const APP_LABELS = {
  finder: '访达 (Finder)',
  explorer: '文件资源管理器',
  filemanager: '文件管理器',
  cursor: 'Cursor',
  vscode: 'VS Code',
  windsurf: 'Windsurf',
  zed: 'Zed',
  xcode: 'Xcode',
  sublimetext: 'Sublime Text',
}

export function appDisplayName(id) {
  return APP_LABELS[id] || id
}

export async function listOpenApps() {
  try {
    const res = await fetch('open-in-app/apps', { headers: { accept: 'application/json' } })
    if (!res.ok) return []
    const data = await res.json()
    return Array.isArray(data?.apps) ? data.apps : []
  } catch {
    return []
  }
}

export async function openPathInApp(appId, targetPath) {
  const res = await fetch('open-in-app/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app: appId, path: targetPath }),
  })
  if (!res.ok) {
    let msg = '无法调用系统应用打开。'
    try {
      const data = await res.json()
      if (data?.message) msg = data.message
    } catch { /* ignore */ }
    throw new Error(msg)
  }
}

export function buildHandoffPrompt(task) {
  const isAudit = task.kind === 'audit'
  const mainFile = isAudit ? '差距报告.md' : '方案.md'
  const hasLocalPath = Boolean(task.path)
  if (isAudit) {
    if (!hasLocalPath) {
      return `我刚用 Harness 蓝图工作台完成了对项目「${task.title}」的反向审计（任务编号：${task.id}）。\n请先读取本次体检的差距报告与反推 PRD，结合优先级最高的 P0/P1 项，和我确认下一步补齐方案（先给方案，确认后再改代码）。`
    }
    return `我刚用 Harness 蓝图工作台完成了对项目「${task.title}」的反向审计。\n- 差距报告：${task.path}/${mainFile}\n- 反推 PRD：${task.path}/本该有的PRD.md\n- 目标项目：${task.project || '见报告'}\n\n请先读取差距报告，结合优先级最高的 P0/P1 项，和我确认下一步补齐方案（先给方案，确认后再改代码）。`
  }
  if (!hasLocalPath) {
    return `我刚用 Harness 蓝图工作台生成了「${task.title}」的产品方案（第 ${task.revision || 1} 版，任务编号：${task.id}）。\n请先获取该蓝图的完整方案与待确认清单（也可使用已导出的交付包），帮我逐条确认未决项；确认后再按 Step 5（骨架 → 硬化 → 产品化）落地实现，能复用 DSH 原生能力的部分不要重复造轮子。`
  }
  return `我刚用 Harness 蓝图工作台生成了「${task.title}」的产品方案（第 ${task.revision || 1} 版）。\n- 完整方案：${task.path}/${mainFile}\n- 结构化结果：${task.path}/plan.json\n\n请先读取方案与待确认清单，帮我逐条确认未决项；确认后再按 Step 5（骨架 → 硬化 → 产品化）落地实现，能复用 DSH 原生能力的部分不要重复造轮子。`
}

export async function handoffToSession(ctx, task) {
  const prompt = buildHandoffPrompt(task)
  let copied = false
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(prompt); copied = true } catch { /* manual copy is still available */ }
  }

  const uiWorkspace = ctx?.get?.('uiWorkspace') || ctx?.uiWorkspace
  const workspaces = ctx?.get?.('workspaces') || ctx?.workspaces
  const layout = ctx?.get?.('layout') || ctx?.layout

  const wsSnap = workspaces?.list?.getSnapshot?.()
  const items = Array.isArray(wsSnap?.items) ? wsSnap.items : []
  const targetWs = (task.project && items.find((w) => w.path === task.project))
    || items.find((w) => w.active || w.isDefault)
    || items[0]

  // DSH 0.3 public UI session launcher: uiWorkspace.startSession(workspaceId, options)
  if (uiWorkspace && typeof uiWorkspace.startSession === 'function') {
    try {
      await uiWorkspace.startSession(targetWs?.workspaceId, {
        prompt,
        whenDraftExists: 'new',
        clearPreviousDraft: false,
      })
      try { layout?.selectPanel?.('conversation') } catch { /* ignore */ }
      return { opened: true, prefilled: true, prompt, copied }
    } catch {
      // Fallback: open conversation without prompt if signature differs across RC builds
      try {
        await uiWorkspace.startSession(targetWs?.workspaceId)
        try { layout?.selectPanel?.('conversation') } catch { /* ignore */ }
        return { opened: true, prefilled: false, prompt, copied }
      } catch { /* fall through */ }
    }
  }

  try { layout?.selectPanel?.('conversation') } catch { /* ignore */ }
  return { opened: false, prefilled: false, prompt, copied }
}
