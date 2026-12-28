import { deploymentMode, isLocalPathAllowed, resolveRequestScope } from './scope.js'
import { BlueprintService } from './service.js'
import { registerBlueprintSkills } from './skills.js'
import { registerBlueprintTools } from './tools.js'
import { checkForPluginUpdate } from './update.js'

const BASE_PATH = '/harness-blueprint'
const MAX_JSON_BYTES = 1_500_000

function sendJson(res, status, body) {
  if (res.headersSent) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BYTES) throw Object.assign(new Error('请求体超过大小限制。'), { status: 413 })
    chunks.push(buf)
  }
  if (!size) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('bad')
    }
    return parsed
  } catch {
    throw Object.assign(new Error('请求不是有效的 JSON 对象。'), { status: 400 })
  }
}

function requestRejection(ctx, req, peer, config) {
  const connection = ctx.get?.('connection')
  if (connection && typeof connection.requestRejection === 'function') {
    const rej = connection.requestRejection({ headers: req.headers })
    if (rej) return rej
  }
  if (!peer) return connection ? 403 : 0
  if (peer.signal?.aborted) return 401
  if (deploymentMode(config) !== 'hosted' && peer.principal?.kind && peer.principal.kind !== 'owner') {
    return 403
  }
  return 0
}

function routePath(rawUrl) {
  const url = new URL(rawUrl || '/', 'http://127.0.0.1')
  let p = url.pathname
  if (p === BASE_PATH) p = '/'
  else if (p.startsWith(`${BASE_PATH}/`)) p = p.slice(BASE_PATH.length)
  return { path: p, searchParams: url.searchParams }
}

function safeDecode(seg) {
  try {
    return decodeURIComponent(seg)
  } catch {
    throw Object.assign(new Error('无效的路径编码。'), { status: 400 })
  }
}

function scopeMatchesEvent(evScope, clientScope) {
  if (!clientScope || clientScope.mode !== 'hosted') return true
  if (!evScope) return false
  return evScope.tenantId === clientScope.tenantId && evScope.userId === clientScope.userId
}

export const name = 'dsh-harness-blueprint'
export const inject = []

export function apply(ctx, config = {}) {
  const service = new BlueprintService(ctx, config)
  const sseClients = new Set()

  ctx.effect(() => () => {
    for (const close of [...sseClients]) {
      try { close() } catch { /* ignore */ }
    }
    sseClients.clear()
    return service.dispose()
  }, 'dsh-harness-blueprint: service lifecycle')

  ctx.inject(['tools'], (scope) => {
    scope.effect(() => registerBlueprintTools(scope.tools, service, config), 'dsh-harness-blueprint: tools')
  })

  ctx.inject(['skills'], (scope) => {
    scope.effect(() => registerBlueprintSkills(scope.skills), 'dsh-harness-blueprint: skills')
  })

  ctx.inject(['webServer'], (scope) => {
    const handler = async (req, res, peer) => {
      try {
        const rej = requestRejection(ctx, req, peer, config)
        if (rej) return sendJson(res, rej, { error: '未授权访问。' })

        const reqScope = resolveRequestScope(req, peer, config)
        const { path, searchParams } = routePath(req.url)
        const method = (req.method || 'GET').toUpperCase()

        if (method === 'GET' && path === '/api/bootstrap') {
          return sendJson(res, 200, await service.getBootstrap(reqScope))
        }

        if (method === 'GET' && path === '/api/version-check') {
          const force = searchParams.get('force') === '1'
          return sendJson(res, 200, await checkForPluginUpdate({ ctx, config, force }))
        }

        if (method === 'POST' && path === '/api/settings') {
          const body = await readJson(req)
          return sendJson(res, 200, await service.updateSettings(body, reqScope))
        }

        if (method === 'POST' && path === '/api/pick-directory') {
          if (!isLocalPathAllowed(reqScope, config)) {
            return sendJson(res, 200, { path: null, unsupported: true })
          }
          const picker = ctx.get?.('directoryPicker')
          const cap = picker?.capability?.()
          if (cap?.kind === 'native' && typeof cap.pick === 'function') {
            const ac = new AbortController()
            req.on('close', () => ac.abort())
            const picked = await cap.pick(ac.signal)
            return sendJson(res, 200, { path: picked || null })
          }
          return sendJson(res, 200, { path: null, unsupported: true })
        }

        if (method === 'POST' && path === '/api/intake/turn') {
          const body = await readJson(req)
          return sendJson(res, 200, await service.runIntakeTurn(body, reqScope))
        }

        if (method === 'GET' && path === '/api/tasks') {
          return sendJson(res, 200, await service.listTasks(reqScope))
        }

        if (method === 'POST' && path === '/api/tasks') {
          const body = await readJson(req)
          return sendJson(res, 201, await service.createTask(body, { scope: reqScope }))
        }

        if (method === 'POST' && path === '/api/tasks/batch-delete') {
          const body = await readJson(req)
          return sendJson(res, 200, await service.deleteTasks(body.ids, reqScope))
        }

        if (method === 'POST' && path === '/api/import') {
          const body = await readJson(req)
          return sendJson(res, 200, await service.importFromDirectory(body.source, reqScope))
        }

        if (method === 'GET' && path === '/api/events') {
          const filterTaskId = searchParams.get('taskId') || null
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          })
          res.write(': connected\n\n')
          const send = (ev) => {
            if (res.writableEnded) return
            if (!scopeMatchesEvent(ev.scope, reqScope)) return
            if (filterTaskId && ev.taskId && ev.taskId !== filterTaskId) return
            const { scope: _s, ...wire } = ev
            if (!filterTaskId && wire.task?.stageOutputs) {
              const { stageOutputs, ...task } = wire.task
              res.write(`data: ${JSON.stringify({ ...wire, task })}\n\n`)
              return
            }
            res.write(`data: ${JSON.stringify(wire)}\n\n`)
          }
          const off = service.subscribe(send)
          const timer = setInterval(() => {
            if (!res.writableEnded) res.write(': ping\n\n')
          }, 15_000)
          timer.unref?.()
          const close = () => {
            clearInterval(timer)
            off()
            sseClients.delete(close)
            if (!res.writableEnded) res.end()
          }
          sseClients.add(close)
          req.on('close', close)
          req.on('error', close)
          if (filterTaskId) {
            try {
              const snap = await service.readTask(filterTaskId, true, reqScope)
              send({ type: 'task:update', taskId: filterTaskId, task: snap, scope: reqScope })
            } catch { /* ignore */ }
          }
          return
        }

        const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path)
        if (taskMatch) {
          const taskId = safeDecode(taskMatch[1])
          if (method === 'GET') return sendJson(res, 200, await service.readTask(taskId, true, reqScope))
          if (method === 'PATCH') {
            const body = await readJson(req)
            return sendJson(res, 200, await service.renameTask(taskId, body, reqScope))
          }
          if (method === 'DELETE') return sendJson(res, 200, await service.deleteTask(taskId, reqScope))
        }

        const actionMatch = /^\/api\/tasks\/([^/]+)\/(stop|resume|refine)$/.exec(path)
        if (actionMatch && method === 'POST') {
          const taskId = safeDecode(actionMatch[1])
          const action = actionMatch[2]
          if (action === 'stop') return sendJson(res, 200, await service.stopTask(taskId, reqScope))
          if (action === 'resume') {
            const body = await readJson(req)
            return sendJson(res, 200, await service.resumeTask(taskId, {
              scope: reqScope,
              max_calls: body.max_calls,
              max_tokens: body.max_tokens,
            }))
          }
          const body = await readJson(req)
          return sendJson(res, 201, await service.refineTask(taskId, body, { scope: reqScope }))
        }

        const suggestMatch = /^\/api\/tasks\/([^/]+)\/questions\/suggest$/.exec(path)
        if (suggestMatch && method === 'POST') {
          const taskId = safeDecode(suggestMatch[1])
          const body = await readJson(req)
          return sendJson(res, 200, await service.suggestAnswer(taskId, body, reqScope))
        }

        const playIntroMatch = /^\/api\/tasks\/([^/]+)\/play\/intro$/.exec(path)
        if (playIntroMatch && method === 'GET') {
          const taskId = safeDecode(playIntroMatch[1])
          return sendJson(res, 200, await service.getPlayIntro(taskId, reqScope))
        }

        const playTurnMatch = /^\/api\/tasks\/([^/]+)\/play\/turn$/.exec(path)
        if (playTurnMatch && method === 'POST') {
          const taskId = safeDecode(playTurnMatch[1])
          const body = await readJson(req)
          return sendJson(res, 200, await service.runPlayTurn(taskId, body, reqScope))
        }

        const delivMatch = /^\/api\/tasks\/([^/]+)\/deliverables\/(review|solution|prd)$/.exec(path)
        if (delivMatch && method === 'GET') {
          const taskId = safeDecode(delivMatch[1])
          const kind = delivMatch[2]
          const { filename, content } = await service.getDeliverable(taskId, kind, reqScope)
          const buf = Buffer.from(content, 'utf8')
          const headers = {
            'content-type': 'text/markdown; charset=utf-8',
            'content-length': String(buf.length),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          }
          if (searchParams.get('download') === '1') {
            headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
          }
          res.writeHead(200, headers)
          res.end(buf)
          return
        }

        const handoffPreviewMatch = /^\/api\/tasks\/([^/]+)\/handoff\/preview$/.exec(path)
        if (handoffPreviewMatch && method === 'GET') {
          const taskId = safeDecode(handoffPreviewMatch[1])
          return sendJson(res, 200, await service.getHandoffPreview(taskId, reqScope))
        }

        const handoffZipMatch = /^\/api\/tasks\/([^/]+)\/handoff\/zip$/.exec(path)
        if (handoffZipMatch && method === 'GET') {
          const taskId = safeDecode(handoffZipMatch[1])
          const confirmations = searchParams.getAll('confirmSensitive')
          const confirmTokens = searchParams.getAll('confirmToken')
          const { filename, buffer } = await service.buildHandoffZip(taskId, reqScope, {
            confirmSensitive: confirmations.length === 1 && confirmations[0] === '1',
            confirmToken: confirmTokens.length === 1 ? confirmTokens[0] : (confirmTokens.length > 1 ? '__invalid__' : null),
          })
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': String(buffer.length),
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          })
          res.end(buffer)
          return
        }

        const fileMatch = /^\/api\/tasks\/([^/]+)\/files\/([^/]+)$/.exec(path)
        if (fileMatch && method === 'GET') {
          const taskId = safeDecode(fileMatch[1])
          const filename = safeDecode(fileMatch[2])
          const content = await service.readArtifact(taskId, filename, reqScope)
          const headers = {
            'content-type': filename.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
            'content-length': String(content.length),
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          }
          if (searchParams.get('download') === '1') {
            headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
          }
          res.writeHead(200, headers)
          res.end(content)
          return
        }

        const compMatch = /^\/api\/components\/(s\d{2})$/.exec(path)
        if (compMatch && method === 'GET') {
          return sendJson(res, 200, await service.getComponentDoc(compMatch[1]))
        }

        sendJson(res, 404, { error: '接口不存在。' })
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded) res.end()
          return
        }
        const status = Number.isInteger(err?.status) ? err.status : 500
        if (status === 409 && err.requiresConfirmation === true) {
          return sendJson(res, status, { error: err.message, requiresConfirmation: true, warnings: err.warnings })
        }
        sendJson(res, status, { error: status >= 500 ? '工作台服务处理失败，请稍后重试。' : err.message })
      }
    }

    scope.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: BASE_PATH,
      auth: 'required',
      handler,
    }), 'dsh-harness-blueprint: /harness-blueprint routes')
  })
}
