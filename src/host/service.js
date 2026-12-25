import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFile, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { runPlan } from './forward.js'
import { prepareHandoffBundle, renderProductPrd, renderProductReviewDoc, renderSolutionDeckDoc } from './handoff.js'
import { runIntakeTurn as executeIntakeTurn } from './intake.js'
import {
  COMPONENTS,
  COMPONENTS_DIR,
  COMPONENT_BY_ID,
  createInitialTrace,
  publicComponents,
} from './knowledge.js'
import {
  Budget,
  BudgetExceeded,
  DshLlmRunner,
  StageOutputInvalid,
  createFallbackRunner,
  listAvailableModels,
  resolveFastRoute,
  resolveRoute,
} from './llm.js'
import { MockRunner } from './mock.js'
import { atomicWrite, readJsonSafe } from './pipeline.js'
import {
  buildEnrichedQuestions,
  loadPlainRewrites,
  readTaskPrdContext,
  rewriteTaskQuestions,
  suggestQuestionAnswer,
} from './plain.js'
import { getPlayIntro as fetchPlayIntro, runPlayTurn as executePlayTurn } from './playground.js'
import { reportStages, stageOutput } from './progress.js'
import { runAudit } from './reverse.js'
import { describeFeature } from './rules.js'
import {
  assertTaskOwnership,
  clientStorageScopeKey,
  defaultLocalScope,
  deploymentMode,
  isLocalPathAllowed,
  scopeStorageKey,
} from './scope.js'
import { assessAgentSuitability } from './suitability.js'

export const ARTIFACTS = new Set([
  '方案.md',
  '差距报告.md',
  '本该有的PRD.md',
  'plan.json',
  'audit.json',
  'input.md',
  'prd.md',
  'audit-input-prd.md',
  'audit-notes.md',
  'clarification.json',
  'inventory.json',
  'usage-log.jsonl',
])

const IMPORTABLE_FILES = new Set([...ARTIFACTS, '.web-task.json', '.web-log.txt'])
const LEASE_STALE_MS = 120_000
const PROMPT_VERSION = 'agent-workshop-020c09b'

export function expandHome(input) {
  const s = String(input || '').trim()
  if (s === '~') return homedir()
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(homedir(), s.slice(2))
  return s
}

export function pendingQuestions(result, kind) {
  if (!result || typeof result !== 'object') return []
  const questions = []
  const seen = new Set()
  const add = (text, category) => {
    if (typeof text !== 'string') return
    const clean = text.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    questions.push({
      id: createHash('sha256').update(clean).digest('hex').slice(0, 20),
      text: clean,
      category,
    })
  }

  if (kind === 'plan') {
    for (const q of (Array.isArray(result.unknowns) ? result.unknowns : [])) add(q, '需求')
    for (const q of (Array.isArray(result.design?.open_questions) ? result.design.open_questions : [])) add(q, '设计')
  } else {
    for (const src of [result.intent || {}, result.prd_extract || {}]) {
      for (const q of (Array.isArray(src?.unknowns) ? src.unknowns : [])) add(q, '需求')
    }
  }
  for (const comp of (Array.isArray(result.components) ? result.components : [])) {
    if (comp?.decision === '待确认') {
      add(`【${comp.id} ${comp.name}】${describeFeature(comp.feature || '')}`, '组件')
    }
  }
  return questions
}

async function isRegularFile(filePath) {
  try {
    const info = await lstat(filePath)
    return info.isFile() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

async function isRealDir(dirPath) {
  try {
    const info = await lstat(dirPath)
    return info.isDirectory() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

function normalizeSpeedMode(raw, strictVote = false) {
  if (raw === 'fast' || raw === 'standard' || raw === 'deep') return raw
  return strictVote ? 'deep' : 'standard'
}

function makeTaskId() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `${stamp}-${randomBytes(3).toString('hex')}`
}

function reconstructTrace(kind, hasPrd, stageNames, hasInventory, completed, result) {
  const set = new Set(stageNames)
  const trace = createInitialTrace(kind, hasPrd)
  for (const node of trace) {
    if (node.id === 'design_retry' || node.id === 'review_retry') {
      if (set.has(node.id) || (completed && result?.design_attempts > 1)) {
        node.included = true
        node.status = 'done'
      }
      continue
    }
    if (!node.included) continue
    if (node.id === 'scanner' && hasInventory) {
      node.status = 'done'
    } else if (node.id === 'rules' && set.has('select')) {
      node.status = 'done'
    } else if (node.id === 'render' && completed) {
      node.status = 'done'
    } else if (set.has(node.id)) {
      node.status = 'done'
    } else if (completed) {
      node.status = 'done'
    }
  }
  return trace
}

export class BlueprintService {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config || {}
    this.mode = deploymentMode(this.config)
    this.instanceId = `inst-${randomUUID().slice(0, 8)}`
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
    this.dataRoot = resolve(expandHome(this.config.dataDir || join(dshHome, 'harness-blueprint')))
    this.runsDir = join(this.dataRoot, 'runs')
    this.settingsPath = join(this.dataRoot, 'settings.json')
    // Only configure legacy import directory when explicitly provided (no personal path hardcoding).
    this.defaultImportSource = this.config.defaultImportSource
      ? resolve(expandHome(this.config.defaultImportSource))
      : ''
    this.active = new Map() // taskId -> { controller, promise, trace, components, logs, budget, scope }
    this.bgJobs = new Map() // taskId -> { controller, promise } (non-blocking post-completion plain rewrites)
    this.startingScopes = new Set() // atomic in-flight start lock per scopeKey
    this.stateSeq = 0
    this.listeners = new Set()
    this.settings = { modelOverride: null, lastImportSource: null }
    this.scopedSettings = new Map()
    this.disposed = false
    this._ready = this._init()
  }

  _runsDirFor(scope) {
    const key = scopeStorageKey(scope)
    return key ? join(this.dataRoot, 'tenants', key, 'runs') : this.runsDir
  }

  _settingsPathFor(scope) {
    const key = scopeStorageKey(scope)
    return key ? join(this.dataRoot, 'tenants', key, 'settings.json') : this.settingsPath
  }

  _nextStateVersion(meta) {
    const prev = Number(meta?.stateVersion || 0)
    const next = Math.max(prev + 1, ++this.stateSeq)
    this.stateSeq = Math.max(this.stateSeq, next)
    return next
  }

  _scopeLeasePath(scope) {
    return join(this._runsDirFor(scope), '.scope-lease.json')
  }

  async _acquireScopeLease(scope, taskId = '') {
    const baseDir = this._runsDirFor(scope)
    await mkdir(baseDir, { recursive: true })
    const leasePath = this._scopeLeasePath(scope)
    const payload = JSON.stringify({
      instanceId: this.instanceId,
      taskId,
      acquiredAt: Date.now(),
      heartbeatAt: Date.now(),
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fh = await open(leasePath, 'wx')
        try {
          await fh.writeFile(payload, 'utf8')
        } finally {
          await fh.close()
        }
        return leasePath
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err
        const existing = await readJsonSafe(leasePath, null)
        const hb = Number(existing?.heartbeatAt || existing?.acquiredAt || 0)
        const sameDeadLocal = existing?.instanceId === this.instanceId
          && (!existing.taskId || !this.active.has(existing.taskId))
        const stale = !existing || sameDeadLocal || (hb > 0 && (Date.now() - hb) >= LEASE_STALE_MS)
        if (stale && attempt === 0) {
          await rm(leasePath, { force: true }).catch(() => {})
          continue
        }
        throw Object.assign(new Error('已有任务正在运行或启动中，请等待完成后再试。'), { status: 409 })
      }
    }
    throw Object.assign(new Error('已有任务正在运行或启动中，请等待完成后再试。'), { status: 409 })
  }

  async _refreshScopeLease(scope, taskId) {
    const leasePath = this._scopeLeasePath(scope)
    const payload = JSON.stringify({
      instanceId: this.instanceId,
      taskId,
      heartbeatAt: Date.now(),
    })
    await atomicWrite(leasePath, payload).catch(() => {})
  }

  async _releaseScopeLease(scope, taskId = null) {
    const leasePath = this._scopeLeasePath(scope)
    const existing = await readJsonSafe(leasePath, null)
    if (!existing || existing.instanceId === this.instanceId) {
      if (!taskId || !existing?.taskId || existing.taskId === taskId) {
        await rm(leasePath, { force: true }).catch(() => {})
      }
    }
  }

  async _loadSettingsFor(scope) {
    const key = scopeStorageKey(scope)
    if (!key) return this.settings
    // In hosted mode always read fresh persisted settings from shared volume to avoid multi-replica stale cache
    const saved = await readJsonSafe(this._settingsPathFor(scope), {})
    const parsed = {
      modelOverride: saved?.modelOverride?.provider && saved?.modelOverride?.model
        ? { provider: String(saved.modelOverride.provider), model: String(saved.modelOverride.model) }
        : null,
      lastImportSource: typeof saved?.lastImportSource === 'string' ? saved.lastImportSource : null,
    }
    this.scopedSettings.set(key, parsed)
    return parsed
  }

  async _init() {
    await mkdir(this.runsDir, { recursive: true })
    const saved = await readJsonSafe(this.settingsPath, {})
    if (saved && typeof saved === 'object') {
      this.settings = {
        modelOverride: saved.modelOverride?.provider && saved.modelOverride?.model
          ? { provider: String(saved.modelOverride.provider), model: String(saved.modelOverride.model) }
          : null,
        lastImportSource: typeof saved.lastImportSource === 'string' ? saved.lastImportSource : null,
      }
    }
    // Recover only stale tasks on startup across local runsDir AND all hosted tenant runsDirs.
    const now = Date.now()
    const runDirsToScan = [this.runsDir]
    const tenantsRoot = join(this.dataRoot, 'tenants')
    if (await isRealDir(tenantsRoot)) {
      for (const tenantName of await readdir(tenantsRoot).catch(() => [])) {
        const tenantDir = join(tenantsRoot, tenantName)
        if (!(await isRealDir(tenantDir))) continue
        for (const userName of await readdir(tenantDir).catch(() => [])) {
          const userRuns = join(tenantDir, userName, 'runs')
          if (await isRealDir(userRuns)) runDirsToScan.push(userRuns)
        }
      }
    }
    for (const runsDir of runDirsToScan) {
      const entries = await readdir(runsDir).catch(() => [])
      for (const name of entries) {
        const dir = join(runsDir, name)
        if (!(await isRealDir(dir))) continue
        const meta = await readJsonSafe(join(dir, '.web-task.json'))
        if (!meta || (meta.status !== 'running' && meta.status !== 'stopping')) continue
        const heartbeat = Number(meta.heartbeatAt || 0)
        const ownedByAnotherLiveReplica = this.mode === 'hosted'
          && meta.ownerInstanceId
          && meta.ownerInstanceId !== this.instanceId
          && heartbeat > 0
          && (now - heartbeat) < LEASE_STALE_MS
        if (ownedByAnotherLiveReplica) continue
        meta.status = 'interrupted'
        meta.error = '上次服务已中断，可从已完成阶段继续。'
        if (Array.isArray(meta.trace)) {
          for (const node of meta.trace) {
            if (node.status === 'running') node.status = 'interrupted'
          }
        }
        await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2))
      }
    }
  }

  async ready() {
    await this._ready
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  _emit(event) {
    for (const fn of this.listeners) {
      try { fn(event) } catch { /* isolate listener failure */ }
    }
  }

  async getSettings(scope = defaultLocalScope()) {
    await this.ready()
    return { ...(await this._loadSettingsFor(scope)) }
  }

  async updateSettings(patch = {}, scope = defaultLocalScope()) {
    await this.ready()
    const current = await this._loadSettingsFor(scope)
    const next = { ...current }
    if (Object.hasOwn(patch, 'modelOverride')) {
      const ov = patch.modelOverride
      if (ov === null || ov === undefined || ov === '') {
        next.modelOverride = null
      } else if (ov && typeof ov === 'object' && ov.provider && ov.model) {
        next.modelOverride = { provider: String(ov.provider), model: String(ov.model) }
      } else {
        throw Object.assign(new Error('模型覆盖参数无效。'), { status: 400 })
      }
    }
    if (typeof patch.lastImportSource === 'string') {
      next.lastImportSource = patch.lastImportSource.trim() || null
    }
    // Persist atomically before mutating in-memory state so failed writes never poison memory.
    await atomicWrite(this._settingsPathFor(scope), JSON.stringify(next, null, 2))
    Object.assign(current, next)
    return this.getBootstrap(scope)
  }

  async getBootstrap(scope = defaultLocalScope()) {
    await this.ready()
    const settings = await this._loadSettingsFor(scope)
    const models = await listAvailableModels(this.ctx)
    const route = resolveRoute(this.ctx, settings.modelOverride)
    const localPathsAllowed = isLocalPathAllowed(scope, this.config)
    const importAvailable = Boolean(localPathsAllowed && this.defaultImportSource && await isRealDir(this.defaultImportSource))
    let importCount = 0
    if (importAvailable) {
      const names = await readdir(this.defaultImportSource).catch(() => [])
      for (const n of names) {
        const d = join(this.defaultImportSource, n)
        if (!(await isRealDir(d))) continue
        if (await isRegularFile(join(d, 'plan.json')) || await isRegularFile(join(d, 'audit.json')) || await isRegularFile(join(d, '.web-task.json'))) {
          importCount += 1
        }
      }
    }
    const picker = this.ctx.get?.('directoryPicker')
    let pickerKind = 'none'
    if (localPathsAllowed) {
      try {
        const cap = picker?.capability?.()
        if (cap?.kind) pickerKind = cap.kind
      } catch { /* ignore */ }
    }
    const activeTaskIds = [...this.active.entries()]
      .filter(([, live]) => scope.mode !== 'hosted' || (live.scope?.tenantId === scope.tenantId && live.scope?.userId === scope.userId))
      .map(([id]) => id)

    return {
      runsDir: scope.mode === 'hosted' ? '' : this._runsDirFor(scope),
      defaultImportSource: importAvailable ? this.defaultImportSource : '',
      importAvailable,
      importCount,
      pickerKind,
      deploymentMode: this.mode,
      localPathsAllowed,
      storageScopeKey: clientStorageScopeKey(scope),
      models,
      activeRoute: route,
      modelOverride: settings.modelOverride,
      components: publicComponents(),
      activeTaskIds,
    }
  }

  async resolveTaskDir(taskId, scope = defaultLocalScope()) {
    await this.ready()
    if (!taskId || typeof taskId !== 'string' || taskId === '.' || taskId === '..' || taskId.includes('/') || taskId.includes('\\')) {
      throw Object.assign(new Error('任务路径无效。'), { status: 400 })
    }
    const baseDir = this._runsDirFor(scope)
    await mkdir(baseDir, { recursive: true })
    const dir = join(baseDir, taskId)
    if (!(await isRealDir(dir))) {
      throw Object.assign(new Error('任务不存在。'), { status: 404 })
    }
    const real = await realpath(dir)
    const realRuns = await realpath(baseDir)
    if (dirname(real) !== realRuns) {
      throw Object.assign(new Error('任务路径无效。'), { status: 400 })
    }
    const meta = await readJsonSafe(join(dir, '.web-task.json'))
    if (meta?.scope) assertTaskOwnership(meta.scope, scope)
    return dir
  }

  async readTask(taskId, detail = false, scope = defaultLocalScope()) {
    const dir = await this.resolveTaskDir(taskId, scope)
    return this._readTaskDir(dir, detail, scope)
  }

  async _readTaskDir(dir, detail = false, scope = defaultLocalScope(), { cachedGroups = null } = {}) {
    const id = basename(dir)
    const meta = (await readJsonSafe(join(dir, '.web-task.json'), {})) || {}
    const live = this.active.get(id)
    // Reclaim expired leases on read (e.g. if a hosted replica crashed and another started before 120s elapsed)
    if (!live && (meta.status === 'running' || meta.status === 'stopping')) {
      const hb = Number(meta.heartbeatAt || 0)
      const stale = !meta.ownerInstanceId
        || meta.ownerInstanceId === this.instanceId
        || hb <= 0
        || (Date.now() - hb) >= LEASE_STALE_MS
      if (stale) {
        meta.status = 'interrupted'
        meta.error = meta.error || '上次服务已中断，可从已完成阶段继续。'
        meta.stateVersion = this._nextStateVersion(meta)
        if (Array.isArray(meta.trace)) {
          for (const node of meta.trace) {
            if (node.status === 'running') node.status = 'interrupted'
          }
        }
        await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2)).catch(() => {})
      }
    }
    const isActivelyRunning = Boolean(live) || meta.status === 'running' || meta.status === 'stopping'
    const plan = isActivelyRunning ? null : await readJsonSafe(join(dir, 'plan.json'))
    const audit = isActivelyRunning ? null : await readJsonSafe(join(dir, 'audit.json'))
    const result = plan || audit || null
    const kind = meta.kind || (audit ? 'audit' : 'plan')
    const files = []
    for (const name of ARTIFACTS) {
      if (isActivelyRunning && (name === 'plan.json' || name === 'audit.json' || name === '方案.md' || name === '差距报告.md')) continue
      if (await isRegularFile(join(dir, name))) files.push(name)
    }
    const info = await stat(dir)
    const status = live ? (meta.status === 'stopping' ? 'stopping' : 'running') : (meta.status || (result ? 'completed' : 'interrupted'))
    const safeComponents = Array.isArray(result?.components) ? result.components : []
    const safeGaps = Array.isArray(result?.gaps) ? result.gaps : []
    const components = live?.components || (safeComponents.length ? safeComponents : null) || (Array.isArray(meta.components) ? meta.components : null)
    const suitability = kind === 'plan' && result
      ? (result.suitability || assessAgentSuitability(result, safeComponents, ''))
      : null

    const hasInputForResume = kind === 'plan'
      ? files.includes('input.md')
      : Boolean(meta.project)

    const rewrites = result ? await loadPlainRewrites(dir) : {}
    const enriched = result ? buildEnrichedQuestions(result, kind, rewrites) : { users: [], devs: [], all: [] }
    const allPending = result ? pendingQuestions(result, kind) : []
    const userPendingCount = kind === 'plan' && (enriched.users.length + enriched.devs.length > 0)
      ? enriched.users.length
      : allPending.length
    const entry = {
      id,
      title: meta.title || result?.title || id,
      kind,
      status,
      stateVersion: Number(meta.stateVersion || 0),
      mock: Boolean(meta.mock ?? (result?.runner === 'mock')),
      created: meta.created || info.mtimeMs / 1000,
      model: meta.model || result?.runner || '',
      files,
      error: meta.error || '',
      resumable: Boolean(meta.kind && hasInputForResume),
      path: scope?.mode === 'hosted' ? '' : dir,
      parent_id: meta.parent_id || null,
      root_id: meta.root_id || id,
      revision: meta.revision || 1,
      imported: Boolean(meta.imported),
      speed_mode: normalizeSpeedMode(meta.speed_mode || result?.speed_mode, Boolean(meta.strict_vote)),
      strict_vote: Boolean(meta.strict_vote),
      stabilize: meta.stabilize !== false,
      budget: live?.budget || result?.budget || meta.budget || null,
      suitability,
      summary: result
        ? (kind === 'plan'
            ? {
                mvpCount: safeComponents.filter((c) => c.decision === '必选').length,
                questionCount: userPendingCount,
                totalQuestionCount: allPending.length,
                devQuestionCount: enriched.devs.length,
                reviewOk: Boolean(result.review?.ok),
                reviewSkipped: Boolean(result.review?.skipped),
                designCheckOk: !(Array.isArray(result.design_check?.errors) && result.design_check.errors.length > 0),
                score: result.review?.score ?? null,
                suitabilityBadge: suitability?.badge || null,
              }
            : {
                completion: result.completion ?? 0,
                questionCount: allPending.length,
                p0p1Count: safeGaps.filter((g) => g.priority === 'P0' || g.priority === 'P1').length,
                reviewOk: Boolean(result.review?.ok),
              })
        : null,
    }

    if (detail) {
      const stagesDir = join(dir, 'stages')
      const stageFiles = (await readdir(stagesDir).catch(() => []))
        .filter((f) => f.endsWith('.json') && !f.endsWith('.meta.json'))
        .map((f) => f.slice(0, -5))
      const prdCandidate = files.includes('audit-input-prd.md') ? 'audit-input-prd.md' : 'prd.md'
      const hasPrd = (status === 'completed' && Boolean(result?.prd_extract))
        || (files.includes(prdCandidate) && (await stat(join(dir, prdCandidate))).size > 0)
      const trace = live?.trace
        || (Array.isArray(meta.trace) && meta.trace.length ? meta.trace : null)
        || reconstructTrace(kind, hasPrd, stageFiles, files.includes('inventory.json'), status === 'completed', result)

      let logs = ''
      if (live) {
        logs = live.logs.join('\n')
      } else if (await isRegularFile(join(dir, '.web-log.txt'))) {
        const raw = await readFile(join(dir, '.web-log.txt'), 'utf8').catch(() => '')
        logs = raw.slice(-30000).split(/\r?\n/).filter((l) => /[▶↻✅⛔]/.test(l)).join('\n')
      }

      let revisions = []
      let groupVersions = []
      if (cachedGroups) {
        revisions = cachedGroups.revisions
        groupVersions = cachedGroups.groupVersions
      } else {
        const baseDir = this._runsDirFor(scope)
        const all = await readdir(baseDir).catch(() => [])
        const sameKindMetas = new Map()
        for (const other of all) {
          if (!other || other.startsWith('.')) continue
          const otherDir = join(baseDir, other)
          if (!(await isRealDir(otherDir))) continue
          const m = await readJsonSafe(join(otherDir, '.web-task.json'))
          if (!m) continue
          const mKind = m.kind || 'plan'
          if (other !== id && m.parent_id === id) {
            revisions.push({ id: other, title: m.title || other, status: m.status || 'completed', revision: m.revision || 2 })
          }
          if (mKind === kind) {
            sameKindMetas.set(other, {
              id: other,
              title: m.title || other,
              status: m.status || 'completed',
              revision: m.revision || 1,
              created: m.created || 0,
              parent_id: m.parent_id || null,
              root_id: m.root_id || other,
            })
          }
        }
        const resolveCanonRoot = (itemId) => {
          let cur = itemId
          const seen = new Set()
          while (cur && !seen.has(cur)) {
            seen.add(cur)
            const node = sameKindMetas.get(cur)
            if (!node) break
            if (node.parent_id && sameKindMetas.has(node.parent_id)) {
              cur = node.parent_id
            } else {
              return node.root_id || cur
            }
          }
          return sameKindMetas.get(itemId)?.root_id || itemId
        }
        const targetCanon = resolveCanonRoot(id)
        for (const item of sameKindMetas.values()) {
          if (resolveCanonRoot(item.id) === targetCanon || item.root_id === entry.root_id) {
            groupVersions.push({
              id: item.id,
              title: item.title,
              status: item.status,
              revision: item.revision,
              created: item.created,
              parent_id: item.parent_id,
            })
          }
        }
        revisions.sort((a, b) => a.revision - b.revision)
        groupVersions.sort((a, b) => (a.revision - b.revision) || (a.created - b.created))
      }

      entry.result = result || {}
      if (suitability && entry.result && !entry.result.suitability) {
        entry.result = { ...entry.result, suitability }
      }
      entry.logs = logs
      entry.project = scope?.mode === 'hosted' ? '' : (meta.project || result?.root || '')
      entry.stages = stageFiles
      entry.trace = trace.map((node) => ({ ...node }))
      const outputs = live?.stageOutputs || meta.stageOutputs
        || (status === 'completed' && reportStages(kind, result, entry.trace))
      if (outputs) {
        entry.stageOutputs = {}
        for (const node of entry.trace) {
          if (node.included === false || node.status !== 'done') continue
          const output = stageOutput(node.id, outputs[node.id])
          if (output) entry.stageOutputs[node.id] = output
        }
      }
      const rulesPending = status !== 'completed' && outputs && !entry.stageOutputs.rules
      entry.components = rulesPending ? null : components || (await readJsonSafe(join(stagesDir, 'select.json')))?.components || null
      entry.questions = allPending
      entry.enrichedQuestions = enriched
      entry.clarification = (await readJsonSafe(join(dir, 'clarification.json'), {})) || {}
      entry.revisions = revisions
      entry.groupVersions = groupVersions
      entry.max_calls = meta.max_calls || 16
      entry.max_tokens = meta.max_tokens || 400_000
    }
    return entry
  }

  async listTasks(scope = defaultLocalScope()) {
    await this.ready()
    const baseDir = this._runsDirFor(scope)
    await mkdir(baseDir, { recursive: true })
    const names = await readdir(baseDir).catch(() => [])
    const items = []
    for (const name of names) {
      if (!name || name.startsWith('.')) continue
      const dir = join(baseDir, name)
      if (!(await isRealDir(dir))) continue
      try {
        const hasAny = (await isRegularFile(join(dir, '.web-task.json')))
          || (await isRegularFile(join(dir, 'plan.json')))
          || (await isRegularFile(join(dir, 'audit.json')))
        if (hasAny) items.push(await this._readTaskDir(dir, false, scope))
      } catch {
        // Isolate malformed/corrupted historical run directories so one bad task never breaks the entire list
      }
    }
    items.sort((a, b) => b.created - a.created)
    return items
  }

  async readArtifact(taskId, filename, scope = defaultLocalScope()) {
    if (!ARTIFACTS.has(filename)) {
      throw Object.assign(new Error('文件不存在。'), { status: 404 })
    }
    const dir = await this.resolveTaskDir(taskId, scope)
    const filePath = join(dir, filename)
    if (!(await isRegularFile(filePath))) {
      throw Object.assign(new Error('文件不存在。'), { status: 404 })
    }
    return readFile(filePath)
  }

  async getComponentDoc(compId) {
    const comp = COMPONENT_BY_ID[compId]
    if (!comp) throw Object.assign(new Error('组件不存在。'), { status: 404 })
    const readme = await readFile(join(COMPONENTS_DIR, comp.folder, 'README.md'), 'utf8').catch(() => '暂无参考文档。')
    const code = await readFile(join(COMPONENTS_DIR, comp.folder, 'code.py'), 'utf8').catch(() => '')
    const { signals: _s, ...meta } = comp
    return { component: meta, content: readme, code }
  }

  async _makeInteractiveRunner(mock, scope, { maxCalls = 8, maxTokens = 80_000, usageLogPath = null } = {}) {
    if (mock) return new MockRunner({ delayMs: 0 })
    const settings = await this._loadSettingsFor(scope)
    const route = resolveRoute(this.ctx, settings.modelOverride)
    if (!route || !this.ctx.get?.('llm')) {
      throw Object.assign(
        new Error('当前没有可用的 DSH 模型。请先在 DeepSeek Harness「设置 → 模型」中配置，或显式开启离线演示。'),
        { status: 400 },
      )
    }
    const budget = new Budget({
      maxCalls,
      maxTokens,
      onRecord: usageLogPath ? (entry) => {
        void appendFile(usageLogPath, `${JSON.stringify({ ...entry, scope: scope?.userId || 'owner' })}\n`, 'utf8').catch(() => {})
      } : null,
    })
    return new DshLlmRunner(this.ctx, { route, budget, maxTokens: 4096 })
  }

  async runIntakeTurn(body = {}, scope = defaultLocalScope()) {
    await this.ready()
    const baseDir = this._runsDirFor(scope)
    await mkdir(baseDir, { recursive: true })
    const runner = await this._makeInteractiveRunner(Boolean(body.mock), scope, {
      maxCalls: 4,
      maxTokens: 60_000,
      usageLogPath: join(dirname(baseDir), 'intake-usage.jsonl'),
    })
    return executeIntakeTurn(body.messages || [], runner, { forceDraft: Boolean(body.forceDraft) })
  }

  async suggestAnswer(taskId, body = {}, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const task = await this._readTaskDir(dir, true, scope)
    const prdText = await readTaskPrdContext(dir, task.result)
    const runner = await this._makeInteractiveRunner(Boolean(task.mock || body.mock), scope, {
      maxCalls: 3,
      maxTokens: 30_000,
      usageLogPath: join(dir, 'usage-log.jsonl'),
    })
    return suggestQuestionAnswer({
      prdText,
      questionText: body.question || '',
      runner,
    })
  }

  async getPlayIntro(taskId, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const task = await this._readTaskDir(dir, true, scope)
    if (task.kind !== 'plan' || task.status !== 'completed') {
      throw Object.assign(new Error('仅已完成的产品方案支持交互试玩。'), { status: 400 })
    }
    const runner = await this._makeInteractiveRunner(Boolean(task.mock), scope, {
      maxCalls: 3,
      maxTokens: 40_000,
      usageLogPath: join(dir, 'usage-log.jsonl'),
    })
    return fetchPlayIntro(task.result, dir, runner)
  }

  async runPlayTurn(taskId, body = {}, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const task = await this._readTaskDir(dir, true, scope)
    if (task.kind !== 'plan' || task.status !== 'completed') {
      throw Object.assign(new Error('仅已完成的产品方案支持交互试玩。'), { status: 400 })
    }
    const prdText = await readTaskPrdContext(dir, task.result)
    const runner = await this._makeInteractiveRunner(Boolean(task.mock || body.mock), scope, {
      maxCalls: 10,
      maxTokens: 100_000,
      usageLogPath: join(dir, 'usage-log.jsonl'),
    })
    return executePlayTurn({
      plan: task.result,
      messages: body.messages || [],
      prdText,
      runner,
    })
  }

  async _collectAncestorHistory(task, scope = defaultLocalScope()) {
    const byId = new Map((task.groupVersions || []).map((v) => [v.id, v]))
    const ancestorIds = []
    const visited = new Set()
    let cursor = task.id
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor)
      ancestorIds.push(cursor)
      const node = cursor === task.id ? task : byId.get(cursor)
      cursor = node?.parent_id || null
    }
    const historyTasks = []
    for (const ancId of ancestorIds.reverse()) {
      const vDir = await this.resolveTaskDir(ancId, scope).catch(() => null)
      if (!vDir) continue
      const vMeta = await readJsonSafe(join(vDir, '.web-task.json'), {})
      if (ancId !== task.id && vMeta?.status && vMeta.status !== 'completed') continue
      const clarification = (await readJsonSafe(join(vDir, 'clarification.json'), {})) || {}
      const info = byId.get(ancId) || { id: ancId, revision: vMeta?.revision || 1, created: vMeta?.created || 0 }
      historyTasks.push({ ...info, clarification })
    }
    return historyTasks
  }

  async getDeliverable(taskId, kind, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const task = await this._readTaskDir(dir, true, scope)
    if (task.kind !== 'plan' || task.status !== 'completed') {
      throw Object.assign(new Error('请先完成产品方案生成，再导出角色交付物。'), { status: 400 })
    }
    const rewrites = await loadPlainRewrites(dir)
    if (kind === 'review') {
      return { filename: '产品评审稿.md', content: renderProductReviewDoc(task.result, task, rewrites) }
    }
    if (kind === 'solution') {
      return { filename: '方案汇报稿.md', content: renderSolutionDeckDoc(task.result, task) }
    }
    if (kind === 'prd') {
      const inputText = await readFile(join(dir, 'input.md'), 'utf8').catch(() => '')
      const historyTasks = await this._collectAncestorHistory(task, scope)
      return { filename: 'PRD.md', content: renderProductPrd(task.result, task, inputText, historyTasks) }
    }
    throw Object.assign(new Error('不支持的交付物类型。'), { status: 404 })
  }

  async _prepareHandoff(taskId, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const task = await this._readTaskDir(dir, true, scope)
    if (task.kind !== 'plan' || task.status !== 'completed' || !task.result || Object.keys(task.result).length === 0) {
      throw Object.assign(new Error('仅已完成的产品方案支持导出研发交接包。'), { status: 400 })
    }
    const rewrites = await loadPlainRewrites(dir)
    const historyTasks = await this._collectAncestorHistory(task, scope)
    return prepareHandoffBundle({
      task,
      taskDir: dir,
      plan: task.result,
      rewrites,
      historyTasks,
    })
  }

  async getHandoffPreview(taskId, scope = defaultLocalScope()) {
    const bundle = await this._prepareHandoff(taskId, scope)
    return {
      filename: bundle.filename,
      rootDir: bundle.rootDir,
      componentIds: bundle.componentIds,
      manifest: bundle.manifest,
      safetyWarnings: bundle.safetyWarnings,
      safetyToken: bundle.safetyToken,
      pendingCounts: bundle.pendingCounts,
    }
  }

  async buildHandoffZip(taskId, scope = defaultLocalScope(), { confirmSensitive = false, confirmToken = null } = {}) {
    const bundle = await this._prepareHandoff(taskId, scope)
    if (bundle.safetyWarnings.length) {
      const tokenMismatch = !confirmToken || confirmToken !== bundle.safetyToken
      if (confirmSensitive !== true || tokenMismatch) {
        throw Object.assign(
          new Error(confirmSensitive === true ? '文件内容或敏感告警已变化，请重新预检并核对告警后再下载。' : '交接包可能包含敏感信息，请核对告警并确认后再下载。'),
          {
            status: 409,
            requiresConfirmation: true,
            warnings: bundle.safetyWarnings,
          },
        )
      }
    }
    return {
      filename: bundle.filename,
      buffer: bundle.buildZip(),
    }
  }

  async _assertCanStart(mock, scope = defaultLocalScope()) {
    const activeForScope = [...this.active.values()].filter(
      (live) => scope.mode !== 'hosted' || (live.scope?.tenantId === scope.tenantId && live.scope?.userId === scope.userId),
    )
    if (activeForScope.length > 0) {
      throw Object.assign(new Error('已有任务正在运行，请等待完成或先停止当前任务。'), { status: 409 })
    }
    if (!mock) {
      const settings = await this._loadSettingsFor(scope)
      const route = resolveRoute(this.ctx, settings.modelOverride)
      if (!route || !this.ctx.get?.('llm')) {
        throw Object.assign(new Error('当前没有可用的 DSH 模型。请先在 DeepSeek Harness「设置 → 模型」中配置，或开启离线演示。'), { status: 400 })
      }
    }
  }

  async createTask(data = {}, { refinement = null, interactiveMockDelay = 450, scope = defaultLocalScope() } = {}) {
    await this.ready()
    const kind = data.kind === 'audit' ? 'audit' : data.kind === 'plan' || data.kind === undefined ? 'plan' : null
    if (!kind) throw Object.assign(new Error('任务类型无效，仅支持 plan 或 audit。'), { status: 400 })
    const mock = Boolean(data.mock)
    const title = String(data.title || '').trim().slice(0, 100)
    const content = String(data.input || '').trim()
    let project = String(data.project || '').trim()
    if (content.length > 150_000) throw Object.assign(new Error('需求正文过长，请控制在 15 万字以内。'), { status: 400 })
    if (kind === 'plan' && !content) throw Object.assign(new Error('请先描述你的想法，或导入一份 PRD。'), { status: 400 })
    if (kind === 'audit') {
      if (!isLocalPathAllowed(scope, this.config)) {
        throw Object.assign(new Error('托管 Web 模式下禁止直接扫描服务器本机路径，请通过授权工作区或代码快照检查。'), { status: 403 })
      }
      if (!project) throw Object.assign(new Error('请先选择或填写目标项目的完整目录路径。'), { status: 400 })
      project = resolve(expandHome(project))
      if (!(await isRealDir(project))) throw Object.assign(new Error(`项目文件夹不存在：${project}`), { status: 400 })
    }
    const maxCalls = data.max_calls === undefined ? 16 : Number(data.max_calls)
    const maxTokens = data.max_tokens === undefined ? 400_000 : Number(data.max_tokens)
    if (!Number.isInteger(maxCalls) || !Number.isInteger(maxTokens) || maxCalls < 1 || maxCalls > 100 || maxTokens < 1000 || maxTokens > 2_000_000) {
      throw Object.assign(new Error('调用上限应为 1–100，Token 上限应为 1,000–2,000,000。'), { status: 400 })
    }

    const lockKey = scopeStorageKey(scope) || '__local__'
    if (this.startingScopes.has(lockKey)) {
      throw Object.assign(new Error('已有任务正在启动，请稍候。'), { status: 409 })
    }
    this.startingScopes.add(lockKey)
    let leaseHeld = false
    let launched = false
    try {
      await this._assertCanStart(mock, scope)
      await this._acquireScopeLease(scope)
      leaseHeld = true

      const settings = await this._loadSettingsFor(scope)
      const taskId = makeTaskId()
      await this._refreshScopeLease(scope, taskId)
      const baseDir = this._runsDirFor(scope)
      const dir = join(baseDir, taskId)
      await mkdir(dir, { recursive: true })
      const isAuditNotesOnly = kind === 'audit' && refinement?.auditHasOriginalPrd === false
      if (isAuditNotesOnly) {
        if (content) await atomicWrite(join(dir, 'audit-notes.md'), content)
      } else {
        await atomicWrite(join(dir, kind === 'plan' ? 'input.md' : 'prd.md'), content)
      }

      const route = mock ? null : resolveRoute(this.ctx, settings.modelOverride)
      const speedMode = normalizeSpeedMode(data.speed_mode, Boolean(data.strict_vote))
      const effectiveStrictVote = speedMode === 'deep' ? true : Boolean(data.strict_vote)
      const hasPrd = kind === 'audit' && !isAuditNotesOnly && content.length > 0
      const trace = createInitialTrace(kind, hasPrd, { speedMode })
      const firstTitle = kind === 'plan'
        ? (content.split(/\r?\n/).find((l) => l.trim()) || '').replace(/^#+\s*/, '').slice(0, 40) || '未命名蓝图'
        : basename(project)

      const meta = {
        kind,
        title: title || firstTitle,
        project,
        mock,
        model: mock ? '离线演示' : `${route.provider}/${route.model}`,
        route,
        created: Date.now() / 1000,
        max_calls: maxCalls,
        max_tokens: maxTokens,
        speed_mode: speedMode,
        strict_vote: effectiveStrictVote,
        stabilize: data.stabilize !== false,
        status: 'running',
        stateVersion: this._nextStateVersion(null),
        error: '',
        revision: 1,
        parent_id: null,
        root_id: taskId,
        scope: { tenantId: scope.tenantId, userId: scope.userId, mode: scope.mode },
        ownerInstanceId: this.instanceId,
        heartbeatAt: Date.now(),
        promptVersion: PROMPT_VERSION,
        trace,
        stageOutputs: {},
      }
      if (refinement) {
        Object.assign(meta, refinement.meta)
        meta.refinementContext = {
          parentId: refinement.meta.parent_id || null,
          parentRevision: refinement.parentRevision || 1,
          revisionNote: refinement.revisionNote || '',
          explicitComponentIds: refinement.explicitComponentIds || [],
        }
        await atomicWrite(join(dir, 'clarification.json'), JSON.stringify(refinement.clarification, null, 2))
      }
      await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2))

      this._launch(taskId, dir, meta, {
        resume: false,
        mockDelayMs: interactiveMockDelay,
        scope,
        parentPlan: refinement?.parentPlan || null,
        parentRevision: refinement?.parentRevision || 1,
        revisionNote: refinement?.revisionNote || '',
        explicitComponentIds: refinement?.explicitComponentIds || [],
      })
      launched = true
      const snap = await this._readTaskDir(dir, true, scope)
      this._emit({ type: 'tasks:refresh', scope })
      return snap
    } finally {
      if (leaseHeld && !launched) await this._releaseScopeLease(scope).catch(() => {})
      this.startingScopes.delete(lockKey)
    }
  }

  async refineTask(taskId, data = {}, opts = {}) {
    await this.ready()
    const scope = opts.scope || defaultLocalScope()
    const dir = await this.resolveTaskDir(taskId, scope)
    const source = await this._readTaskDir(dir, true, scope)
    if (source.status !== 'completed' || !source.result || Object.keys(source.result).length === 0) {
      throw Object.assign(new Error('请等待当前蓝图生成完成，再回复追问。'), { status: 400 })
    }
    const answers = data.answers && typeof data.answers === 'object' && !Array.isArray(data.answers) ? data.answers : {}
    const notes = typeof data.notes === 'string' ? data.notes.trim() : ''
    if (notes.length > 30_000) throw Object.assign(new Error('补充说明请控制在 30,000 字以内。'), { status: 400 })

    const qMap = new Map(source.questions.map((q) => [q.id, q]))
    const submitted = []
    const explicitComponentIds = []
    for (const [qid, ans] of Object.entries(answers)) {
      if (!qMap.has(qid) || typeof ans !== 'string') {
        throw Object.assign(new Error('追问内容已变化，请刷新后再回复。'), { status: 400 })
      }
      if (ans.length > 8000) throw Object.assign(new Error('单条回答请控制在 8,000 字以内。'), { status: 400 })
      if (ans.trim()) {
        const qObj = qMap.get(qid)
        submitted.push({ ...qObj, answer: ans.trim() })
        const compTag = /^【(s\d{2})\s/i.exec(qObj.text)
        if (compTag) explicitComponentIds.push(compTag[1].toLowerCase())
      }
    }
    if (!submitted.length && !notes) {
      throw Object.assign(new Error('请至少回答一个问题，或填写补充说明。'), { status: 400 })
    }

    const auditPrdPath = await isRegularFile(join(dir, 'audit-input-prd.md'))
      ? join(dir, 'audit-input-prd.md')
      : join(dir, 'prd.md')
    const inputPath = source.kind === 'plan' ? join(dir, 'input.md') : auditPrdPath
    let original = ''
    let auditHasOriginalPrd = false
    if (await isRegularFile(inputPath)) {
      original = await readFile(inputPath, 'utf8')
      auditHasOriginalPrd = source.kind === 'audit' && original.trim().length > 0
    } else if (source.kind === 'plan') {
      throw Object.assign(new Error('该历史方案缺少 input.md，无法还原原始需求，请通过新建导入。'), { status: 400 })
    }

    const meta = (await readJsonSafe(join(dir, '.web-task.json'), {})) || {}
    const revision = (meta.revision || 1) + 1
    const clarification = {
      parent_id: taskId,
      revision,
      questions: source.questions,
      answers: submitted,
      notes,
      created: Date.now() / 1000,
    }
    const content = `${original}\n\n## 用户补充确认（第 ${revision} 版）\n${JSON.stringify({
      '待确认问题（仅供定位，不代表事实）': source.questions,
      '逐条回答': submitted,
      '用户统一回复与修改要求': notes,
    }, null, 2)}`
    if (content.length > 150_000) {
      throw Object.assign(new Error('多轮需求已超过 15 万字，请整理为新的 PRD 后新建蓝图。'), { status: 400 })
    }
    const baseTitle = meta.base_title || source.title
    const revisionNote = [notes, ...submitted.map((a) => `${a.text}：${a.answer}`)].filter(Boolean).join('\n')

    return this.createTask({
      kind: source.kind,
      title: `${baseTitle} · 第${revision}版`,
      input: content,
      mock: source.mock,
      project: meta.project || source.result.root || '',
      max_calls: meta.max_calls || 16,
      max_tokens: meta.max_tokens || 400_000,
      speed_mode: data.speed_mode !== undefined ? data.speed_mode : (meta.speed_mode || 'standard'),
      strict_vote: data.strict_vote !== undefined ? Boolean(data.strict_vote) : Boolean(meta.strict_vote),
      stabilize: data.stabilize !== undefined ? Boolean(data.stabilize) : (meta.stabilize !== false),
    }, {
      ...opts,
      scope,
      refinement: {
        meta: { parent_id: taskId, revision, base_title: baseTitle, root_id: meta.root_id || taskId },
        clarification,
        parentPlan: source.kind === 'plan' ? source.result : null,
        parentRevision: meta.revision || 1,
        revisionNote,
        explicitComponentIds,
        auditHasOriginalPrd,
      },
    })
  }

  async stopTask(taskId, scope = defaultLocalScope()) {
    await this.ready()
    const dir = await this.resolveTaskDir(taskId, scope)
    const live = this.active.get(taskId)
    if (!live) throw Object.assign(new Error('该任务目前没有运行。'), { status: 400 })
    live.stopping = true
    const meta = (await readJsonSafe(join(dir, '.web-task.json'), {})) || {}
    meta.status = 'stopping'
    meta.stateVersion = this._nextStateVersion(meta)
    await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2))
    live.controller.abort(new DOMException('用户停止了任务', 'AbortError'))
    const snapshot = await this._readTaskDir(dir, true, scope)
    this._emit({ type: 'task:update', taskId, task: snapshot, scope, lifecycle: true })
    return snapshot
  }

  async resumeTask(taskId, opts = {}) {
    await this.ready()
    const scope = opts.scope || defaultLocalScope()
    const lockKey = scopeStorageKey(scope) || '__local__'
    if (this.startingScopes.has(lockKey)) {
      throw Object.assign(new Error('已有任务正在启动，请稍候。'), { status: 409 })
    }
    this.startingScopes.add(lockKey)
    let leaseHeld = false
    let launched = false
    try {
      const dir = await this.resolveTaskDir(taskId, scope)
      const meta = await readJsonSafe(join(dir, '.web-task.json'))
      if (!meta || !['failed', 'interrupted', 'stopped'].includes(meta.status)) {
        throw Object.assign(new Error('此任务无需继续。'), { status: 400 })
      }
      if (meta.kind === 'audit') {
        if (!isLocalPathAllowed(scope, this.config)) {
          throw Object.assign(new Error('当前策略已禁止扫描服务器本机路径，无法续跑该项目体检。'), { status: 403 })
        }
        if (!meta.project || !(await isRealDir(meta.project))) {
          throw Object.assign(new Error(`项目文件夹不存在或不可访问：${meta.project || '未记录'}`), { status: 400 })
        }
      } else if (!(await isRegularFile(join(dir, 'input.md')))) {
        throw Object.assign(new Error('该任务缺少原始需求文件 input.md，无法续跑。'), { status: 400 })
      }
      if (opts.max_calls !== undefined) {
        const mc = Number(opts.max_calls)
        if (!Number.isInteger(mc) || mc < 1 || mc > 100) {
          throw Object.assign(new Error('调用上限应为 1–100。'), { status: 400 })
        }
        meta.max_calls = mc
      }
      if (opts.max_tokens !== undefined) {
        const mt = Number(opts.max_tokens)
        if (!Number.isInteger(mt) || mt < 1000 || mt > 2_000_000) {
          throw Object.assign(new Error('Token 上限应为 1,000–2,000,000。'), { status: 400 })
        }
        meta.max_tokens = mt
      }
      const mock = Boolean(meta.mock)
      await this._assertCanStart(mock, scope)
      await this._acquireScopeLease(scope, taskId)
      leaseHeld = true
      const settings = await this._loadSettingsFor(scope)
      const route = mock ? null : resolveRoute(this.ctx, settings.modelOverride)
      meta.status = 'running'
      meta.stateVersion = this._nextStateVersion(meta)
      meta.error = ''
      meta.model = mock ? '离线演示' : `${route.provider}/${route.model}`
      meta.route = route
      meta.ownerInstanceId = this.instanceId
      meta.heartbeatAt = Date.now()
      const prdPath = (await isRegularFile(join(dir, 'audit-input-prd.md'))) ? join(dir, 'audit-input-prd.md') : join(dir, 'prd.md')
      const hasPrd = meta.kind === 'audit' && await isRegularFile(prdPath) && (await stat(prdPath)).size > 0
      const resumeSpeedMode = normalizeSpeedMode(meta.speed_mode, Boolean(meta.strict_vote))
      meta.speed_mode = resumeSpeedMode
      meta.trace = createInitialTrace(meta.kind, hasPrd, { speedMode: resumeSpeedMode })
      meta.stageOutputs = {}
      meta.components = null
      await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2))

      let parentPlan = null
      const rctx = meta.refinementContext || null
      if (meta.kind === 'plan' && (rctx?.parentId || meta.parent_id)) {
        const pDir = await this.resolveTaskDir(rctx?.parentId || meta.parent_id, scope).catch(() => null)
        if (pDir) parentPlan = await readJsonSafe(join(pDir, 'plan.json'))
      }

      this._launch(taskId, dir, meta, {
        resume: true,
        mockDelayMs: opts.interactiveMockDelay ?? 450,
        scope,
        parentPlan,
        parentRevision: rctx?.parentRevision || Math.max(1, (meta.revision || 1) - 1),
        revisionNote: rctx?.revisionNote || '',
        explicitComponentIds: rctx?.explicitComponentIds || [],
      })
      launched = true
      return this._readTaskDir(dir, true, scope)
    } finally {
      if (leaseHeld && !launched) await this._releaseScopeLease(scope, taskId).catch(() => {})
      this.startingScopes.delete(lockKey)
    }
  }

  async renameTask(taskId, body = {}, scope = defaultLocalScope()) {
    await this.ready()
    const rawTitle = String(body?.title || '').trim()
    const cleanBase = rawTitle.replace(/\s*·\s*第\s*\d+\s*版\s*$/, '').trim().slice(0, 100)
    if (!cleanBase) {
      throw Object.assign(new Error('蓝图名称不能为空。'), { status: 400 })
    }
    if (this.active.has(taskId)) {
      throw Object.assign(new Error('任务正在运行中，请等待完成或停止后再重命名。'), { status: 409 })
    }
    const dir = await this.resolveTaskDir(taskId, scope)
    const snap = await this._readTaskDir(dir, true, scope)
    if (snap.status === 'running' || snap.status === 'stopping') {
      throw Object.assign(new Error('任务正在运行中，请等待完成或停止后再重命名。'), { status: 409 })
    }
    const applyToGroup = body?.applyToGroup !== false
    const targetIds = applyToGroup && Array.isArray(snap.groupVersions) && snap.groupVersions.length > 0
      ? [...new Set([taskId, ...snap.groupVersions.map((v) => v.id)])]
      : [taskId]

    const updatedIds = []
    for (const id of targetIds) {
      if (this.active.has(id)) continue
      const tDir = await this.resolveTaskDir(id, scope).catch(() => null)
      if (!tDir) continue
      const metaPath = join(tDir, '.web-task.json')
      const existing = await readJsonSafe(metaPath, null)
      if (existing && (existing.status === 'running' || existing.status === 'stopping')) {
        const hb = Number(existing.heartbeatAt || 0)
        if (existing.ownerInstanceId && existing.ownerInstanceId !== this.instanceId && hb > 0 && (Date.now() - hb) < LEASE_STALE_MS) {
          continue
        }
      }
      const meta = existing && typeof existing === 'object' ? { ...existing } : {
        id,
        kind: snap.kind || 'plan',
        status: snap.status || 'completed',
        created: snap.created || Date.now() / 1000,
      }
      const rev = Number(meta.revision || 1)
      meta.title = rev > 1 ? `${cleanBase} · 第${rev}版` : cleanBase
      meta.stateVersion = this._nextStateVersion(meta)
      await atomicWrite(metaPath, JSON.stringify(meta, null, 2))
      updatedIds.push(id)
    }

    const updated = await this._readTaskDir(dir, true, scope)
    this._emit({ type: 'task:update', taskId, task: updated, scope, lifecycle: true })
    this._emit({ type: 'tasks:refresh', scope })
    return { task: updated, updatedIds }
  }

  async _cancelBgJob(taskId) {
    const job = this.bgJobs.get(taskId)
    if (!job) return
    job.controller.abort(new DOMException('任务已取消或删除', 'AbortError'))
    await job.promise.catch(() => {})
  }

  _startPlainRewriteBackground({ taskId, dir, plan, meta, scope, fastRoute }) {
    if (this.disposed || meta.mock) return
    const controller = new AbortController()
    const usageLogPath = join(dir, 'usage-log.jsonl')
    const baseBudget = plan?.budget || meta.budget || {}
    const bgBudget = new Budget({
      maxCalls: Math.max((meta.max_calls || 16) + 2, (baseBudget.calls || 0) + 2),
      maxTokens: meta.max_tokens || 400_000,
      prior: baseBudget,
      onRecord: (entry) => {
        void appendFile(
          usageLogPath,
          `${JSON.stringify({ ...entry, task_id: taskId, scope: scope?.userId || 'owner' })}\n`,
          'utf8',
        ).catch(() => {})
      },
    })
    const primaryBg = new DshLlmRunner(this.ctx, { route: meta.route, budget: bgBudget, signal: controller.signal })
    const fastBg = fastRoute
      ? new DshLlmRunner(this.ctx, { route: fastRoute, budget: bgBudget, signal: controller.signal })
      : null
    const bgRunner = createFallbackRunner(primaryBg, fastBg)

    const promise = (async () => {
      try {
        if (controller.signal.aborted || !(await isRealDir(dir))) return
        await rewriteTaskQuestions(plan, 'plan', bgRunner, dir)
        if (controller.signal.aborted || !(await isRealDir(dir))) return
        const latestPlan = await readJsonSafe(join(dir, 'plan.json'))
        if (latestPlan) {
          latestPlan.budget = bgBudget.summary()
          await atomicWrite(join(dir, 'plan.json'), JSON.stringify(latestPlan, null, 2))
        }
        const latestMeta = await readJsonSafe(join(dir, '.web-task.json'))
        if (latestMeta && latestMeta.status === 'completed') {
          latestMeta.budget = bgBudget.summary()
          latestMeta.stateVersion = this._nextStateVersion(latestMeta)
          await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(latestMeta, null, 2))
        }
        const snapshot = await this._readTaskDir(dir, true, scope)
        if (!controller.signal.aborted) {
          this._emit({ type: 'task:update', taskId, task: snapshot, scope, lifecycle: false })
        }
      } catch {
        // Best-effort background enhancement: task is already completed with heuristic questions.
      } finally {
        if (this.bgJobs.get(taskId)?.controller === controller) {
          this.bgJobs.delete(taskId)
        }
      }
    })()

    this.bgJobs.set(taskId, { controller, promise })
  }

  async deleteTask(taskId, scope = defaultLocalScope()) {
    await this.ready()
    if (this.active.has(taskId)) {
      throw Object.assign(new Error('请先停止正在运行的任务再删除。'), { status: 409 })
    }
    const dir = await this.resolveTaskDir(taskId, scope)
    const meta = await readJsonSafe(join(dir, '.web-task.json'))
    if (meta && (meta.status === 'running' || meta.status === 'stopping')) {
      const hb = Number(meta.heartbeatAt || 0)
      if (meta.ownerInstanceId && meta.ownerInstanceId !== this.instanceId && hb > 0 && (Date.now() - hb) < LEASE_STALE_MS) {
        throw Object.assign(new Error('该任务正在其他服务实例运行中，请稍后再删除。'), { status: 409 })
      }
    }
    await this._cancelBgJob(taskId)
    await rm(dir, { recursive: true, force: true })
    this._emit({ type: 'task:deleted', taskId, scope })
    return { deleted: true, id: taskId }
  }

  async deleteTasks(ids = [], scope = defaultLocalScope()) {
    await this.ready()
    if (!Array.isArray(ids) || ids.length === 0) {
      throw Object.assign(new Error('请选择至少一条要删除的蓝图。'), { status: 400 })
    }
    const uniqueIds = [...new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 200)
    if (!uniqueIds.length) {
      throw Object.assign(new Error('请选择至少一条要删除的蓝图。'), { status: 400 })
    }
    const deletedIds = []
    const skipped = []
    for (const taskId of uniqueIds) {
      if (this.active.has(taskId)) {
        skipped.push({ id: taskId, reason: '任务正在运行中，请先停止' })
        continue
      }
      let dir
      try {
        dir = await this.resolveTaskDir(taskId, scope)
      } catch (err) {
        skipped.push({ id: taskId, reason: err?.message || '任务不存在或无权删除' })
        continue
      }
      const meta = await readJsonSafe(join(dir, '.web-task.json'))
      if (meta && (meta.status === 'running' || meta.status === 'stopping')) {
        const hb = Number(meta.heartbeatAt || 0)
        if (meta.ownerInstanceId && meta.ownerInstanceId !== this.instanceId && hb > 0 && (Date.now() - hb) < LEASE_STALE_MS) {
          skipped.push({ id: taskId, reason: '该任务正在其他实例运行中' })
          continue
        }
      }
      await this._cancelBgJob(taskId)
      await rm(dir, { recursive: true, force: true })
      deletedIds.push(taskId)
      this._emit({ type: 'task:deleted', taskId, scope })
    }
    if (deletedIds.length > 0) {
      this._emit({ type: 'tasks:refresh', scope })
    }
    return { deletedIds, skipped, deletedCount: deletedIds.length }
  }

  async waitForTask(taskId, signal, scope = defaultLocalScope()) {
    const live = this.active.get(taskId)
    if (live) {
      if (signal) {
        await Promise.race([
          live.promise,
          new Promise((_, rej) => {
            if (signal.aborted) return rej(signal.reason || new DOMException('Aborted', 'AbortError'))
            signal.addEventListener('abort', () => rej(signal.reason || new DOMException('Aborted', 'AbortError')), { once: true })
          }),
        ])
      } else {
        await live.promise
      }
    }
    return this.readTask(taskId, true, scope)
  }

  async importFromDirectory(sourceInput, scope = defaultLocalScope()) {
    await this.ready()
    if (!isLocalPathAllowed(scope, this.config)) {
      throw Object.assign(new Error('托管 Web 模式下禁止从服务器本机路径导入。'), { status: 403 })
    }
    const rawSource = sourceInput || this.defaultImportSource
    if (!rawSource) {
      throw Object.assign(new Error('请提供要导入的目录路径。'), { status: 400 })
    }
    const src = resolve(expandHome(rawSource))
    if (!(await isRealDir(src))) {
      throw Object.assign(new Error(`导入目录不存在：${src}`), { status: 400 })
    }
    const baseDir = this._runsDirFor(scope)
    await mkdir(baseDir, { recursive: true })
    if (src === baseDir) {
      return { imported: 0, skipped: 0, total: 0, source: src }
    }
    const names = await readdir(src)
    let imported = 0
    let skipped = 0
    for (const name of names) {
      if (!name || name.startsWith('.') || name.includes('/') || name.includes('\\')) continue
      const fromDir = join(src, name)
      if (!(await isRealDir(fromDir))) continue
      const valid = (await isRegularFile(join(fromDir, 'plan.json')))
        || (await isRegularFile(join(fromDir, 'audit.json')))
        || (await isRegularFile(join(fromDir, '.web-task.json')))
      if (!valid) continue
      const toDir = join(baseDir, name)
      if (await isRealDir(toDir)) {
        skipped += 1
        continue
      }
      const stagingDir = join(baseDir, `.import-tmp-${name}-${randomBytes(4).toString('hex')}`)
      try {
        await mkdir(stagingDir, { recursive: true })
        for (const fname of IMPORTABLE_FILES) {
          const fsrc = join(fromDir, fname)
          if (await isRegularFile(fsrc)) {
            await copyFile(fsrc, join(stagingDir, fname))
          }
        }
        const fromStages = join(fromDir, 'stages')
        if (await isRealDir(fromStages)) {
          const toStages = join(stagingDir, 'stages')
          await mkdir(toStages, { recursive: true })
          for (const sf of await readdir(fromStages)) {
            if (sf.endsWith('.json') && await isRegularFile(join(fromStages, sf))) {
              await copyFile(join(fromStages, sf), join(toStages, sf))
            }
          }
        }
        const meta = (await readJsonSafe(join(stagingDir, '.web-task.json'), {})) || {}
        meta.imported = true
        if (meta.status === 'running' || meta.status === 'stopping') {
          meta.status = 'interrupted'
          meta.error = '导入的历史任务未完成，可从已完成阶段继续。'
          if (Array.isArray(meta.trace)) {
            for (const n of meta.trace) {
              if (n.status === 'running') n.status = 'interrupted'
            }
          }
        }
        await atomicWrite(join(stagingDir, '.web-task.json'), JSON.stringify(meta, null, 2))
        await rename(stagingDir, toDir)
        imported += 1
      } catch {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
      }
    }
    const settings = await this._loadSettingsFor(scope)
    settings.lastImportSource = src
    await atomicWrite(this._settingsPathFor(scope), JSON.stringify(settings, null, 2))
    this._emit({ type: 'tasks:refresh', scope })
    return { imported, skipped, total: imported + skipped, source: src }
  }

  _launch(taskId, dir, meta, {
    resume = false,
    mockDelayMs = 450,
    scope = defaultLocalScope(),
    parentPlan = null,
    parentRevision = 1,
    revisionNote = '',
    explicitComponentIds = [],
  } = {}) {
    const controller = new AbortController()
    const trace = (Array.isArray(meta.trace) && meta.trace.length
      ? meta.trace
      : createInitialTrace(meta.kind, false)).map((n) => ({ ...n }))
    const live = {
      controller,
      trace,
      stageOutputs: meta.stageOutputs,
      components: null,
      logs: [],
      budget: resume ? (meta.budget || null) : null,
      scope,
      promise: null,
    }
    this.active.set(taskId, live)

    const findNode = (stageId) => trace.find((n) => n.id === stageId)
    let persistChain = Promise.resolve()
    const persistMeta = () => {
      if (live.stopping && meta.status === 'running') meta.status = 'stopping'
      meta.trace = trace.map((n) => ({ ...n }))
      meta.budget = live.budget
      meta.heartbeatAt = Date.now()
      persistChain = persistChain
        .then(() => atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2)))
        .catch(() => {})
    }
    const pushLog = (line) => {
      live.logs.push(line)
      if (live.logs.length > 400) live.logs.shift()
    }
    let lastBroadcast = 0
    let sequence = 0
    let lastSent = 0
    let cachedGroups = null
    const broadcast = async (force = false, lifecycle = false) => {
      const now = Date.now()
      if (!force && now - lastBroadcast < 120) return
      lastBroadcast = now
      const frame = ++sequence
      try {
        const snapshot = await this._readTaskDir(dir, true, scope, { cachedGroups: force ? null : cachedGroups })
        if (!cachedGroups || force) {
          cachedGroups = { revisions: snapshot.revisions, groupVersions: snapshot.groupVersions }
        }
        if (frame < lastSent || (this.active.has(taskId) && this.active.get(taskId) !== live)) return
        lastSent = frame
        this._emit({ type: 'task:update', taskId, task: snapshot, scope, lifecycle })
      } catch { /* ignore */ }
    }
    const heartbeatTimer = setInterval(() => {
      if (this.active.get(taskId) !== live) return
      persistMeta()
      void this._refreshScopeLease(scope, taskId)
    }, 15_000)
    heartbeatTimer.unref?.()

    const onStageEvent = (ev) => {
      const node = findNode(ev.stage)
      if (!node) return
      if (ev.type === 'activate') {
        node.included = true
        node.status = 'planned'
        node.detail = ev.detail || ''
      } else if (ev.type === 'start') {
        node.included = true
        node.status = 'running'
        node.startedAt = ev.startedAt || Date.now()
        node.detail = ev.detail || ''
      } else if (ev.type === 'progress') {
        node.detail = ev.detail || node.detail
        void broadcast(false)
        return
      } else if (ev.type === 'cached') {
        node.included = true
        node.status = 'done'
        node.cached = true
        node.detail = '沿用上次缓存'
      } else if (ev.type === 'done') {
        node.included = true
        node.status = 'done'
        node.finishedAt = Date.now()
        if (ev.durationMs !== undefined) node.durationMs = ev.durationMs
        if (ev.tokens) node.tokens = ev.tokens
        if (ev.detail) node.detail = ev.detail
      } else if (ev.type === 'aborted') {
        node.status = 'interrupted'
        node.detail = '已停止'
      } else if (ev.type === 'error') {
        node.status = 'error'
        node.detail = String(ev.error || '').slice(0, 120)
      }
      if (node.status === 'done' && ev.output) live.stageOutputs[ev.stage] = ev.output
      persistMeta()
      void broadcast(true)
    }

    const usageLogPath = join(dir, 'usage-log.jsonl')
    const budget = new Budget({
      maxCalls: meta.max_calls || 16,
      maxTokens: meta.max_tokens || 400_000,
      prior: resume ? meta.budget : null,
      onRecord: (entry) => {
        live.budget = budget.summary()
        void appendFile(
          usageLogPath,
          `${JSON.stringify({ ...entry, task_id: taskId, scope: scope?.userId || 'owner' })}\n`,
          'utf8',
        ).catch(() => {})
      },
    })

    const runner = meta.mock
      ? new MockRunner({ delayMs: mockDelayMs, signal: controller.signal })
      : new DshLlmRunner(this.ctx, {
          route: meta.route,
          budget,
          signal: controller.signal,
          onStream: (chars) => {
            const current = trace.find((n) => n.status === 'running')
            if (current) {
              current.detail = `已生成 ${chars.toLocaleString()} 字…`
              live.budget = budget.summary()
              void broadcast(false)
            }
          },
        })

    const run = async () => {
      let postPlainBg = null
      try {
        if (resume && await isRegularFile(join(dir, '.web-log.txt'))) {
          const prev = await readFile(join(dir, '.web-log.txt'), 'utf8').catch(() => '')
          if (prev) live.logs = prev.split(/\r?\n/).filter(Boolean).slice(-200)
        }
        const speedMode = normalizeSpeedMode(meta.speed_mode, Boolean(meta.strict_vote))
        const fastRoute = (!meta.mock && speedMode !== 'deep')
          ? await resolveFastRoute(this.ctx, meta.route)
          : null
        const helperRunner = fastRoute
          ? createFallbackRunner(
              runner,
              new DshLlmRunner(this.ctx, {
                route: fastRoute,
                budget,
                signal: controller.signal,
                onStream: runner.onStream,
              }),
            )
          : null
        if (fastRoute) {
          pushLog(`  ⚡ 轻量步骤自动分流快模型：${fastRoute.model}`)
        }
        if (meta.kind === 'plan') {
          const inputText = await readFile(join(dir, 'input.md'), 'utf8')
          const { plan } = await runPlan(inputText, runner, dir, {
            resume,
            signal: controller.signal,
            speedMode,
            helperRunner,
            strictVote: Boolean(meta.strict_vote),
            stabilize: meta.stabilize !== false,
            parentPlan,
            parentRevision,
            revisionNote,
            explicitComponentIds,
            onLog: pushLog,
            onStageEvent,
            onComponents: (decisions) => {
              live.components = decisions
              meta.components = decisions
              persistMeta()
              void broadcast(true)
            },
          })
          if (meta.mock) {
            // Instant local heuristic (<1ms) for offline demo tasks
            await rewriteTaskQuestions(plan, 'plan', runner, dir, { onLog: pushLog }).catch(() => {})
          } else {
            // Defer LLM plain-language question rewriting to non-blocking background so users see 方案.md immediately!
            postPlainBg = { taskId, dir, plan, meta, scope, fastRoute }
          }
        } else {
          const auditPrdFile = (await isRegularFile(join(dir, 'audit-input-prd.md')))
            ? join(dir, 'audit-input-prd.md')
            : join(dir, 'prd.md')
          const prdText = (await isRegularFile(auditPrdFile))
            ? await readFile(auditPrdFile, 'utf8')
            : ''
          const auditNotes = (await isRegularFile(join(dir, 'audit-notes.md')))
            ? await readFile(join(dir, 'audit-notes.md'), 'utf8')
            : ''
          await runAudit(meta.project, runner, dir, {
            prdText,
            auditNotes,
            resume,
            signal: controller.signal,
            onLog: pushLog,
            onStageEvent,
            onComponents: (decisions) => {
              live.components = decisions
              meta.components = decisions
              persistMeta()
              void broadcast(true)
            },
          })
        }
        live.budget = meta.mock ? null : budget.summary()
        meta.status = 'completed'
        meta.error = ''
      } catch (err) {
        live.budget = meta.mock ? null : budget.summary()
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          meta.status = this.disposed ? 'interrupted' : 'stopped'
          meta.error = '已停止，已完成的阶段已保存，可从断点继续。'
          pushLog('  ⛔ 任务已停止')
        } else if (err instanceof BudgetExceeded) {
          meta.status = 'failed'
          meta.error = `${err.message}。已完成的阶段已保存，可提高预算后继续。`
          pushLog(`  ⛔ ${err.message}`)
        } else if (err instanceof StageOutputInvalid) {
          meta.status = 'failed'
          meta.error = `${err.message}。可直接点击「从断点继续」重试该阶段。`
          pushLog(`  ⛔ ${err.message}`)
        } else {
          meta.status = 'failed'
          const rawMsg = String(err?.message || '任务未完成')
          meta.error = rawMsg.length > 260 ? `${rawMsg.slice(0, 260)}…` : rawMsg
          pushLog(`  ⛔ ${meta.error}`)
        }
      } finally {
        clearInterval(heartbeatTimer)
        for (const node of trace) {
          if (node.status !== 'running' || meta.status === 'completed') continue
          node.status = meta.status === 'failed' ? 'error' : 'interrupted'
          node.detail = meta.status === 'failed' ? '该阶段未完成' : '已停止'
        }
        meta.finished = Date.now() / 1000
        meta.heartbeatAt = Date.now()
        meta.stateVersion = this._nextStateVersion(meta)
        meta.trace = trace
        meta.budget = live.budget
        await persistChain.catch(() => {})
        await atomicWrite(join(dir, '.web-log.txt'), live.logs.join('\n') + '\n').catch(() => {})
        await atomicWrite(join(dir, '.web-task.json'), JSON.stringify(meta, null, 2)).catch(() => {})
        if (this.active.get(taskId) === live) this.active.delete(taskId)
        await this._releaseScopeLease(scope, taskId).catch(() => {})
        await broadcast(true, true)
        this._emit({ type: 'tasks:refresh', scope })
        if (postPlainBg && meta.status === 'completed' && !this.disposed) {
          this._startPlainRewriteBackground(postPlainBg)
        }
      }
    }

    live.promise = run()
  }

  async dispose() {
    this.disposed = true
    const waits = []
    for (const live of this.active.values()) {
      live.controller.abort(new DOMException('插件卸载', 'AbortError'))
      waits.push(live.promise?.catch(() => {}))
    }
    for (const job of this.bgJobs.values()) {
      job.controller.abort(new DOMException('插件卸载', 'AbortError'))
      waits.push(job.promise?.catch(() => {}))
    }
    await Promise.allSettled(waits)
    this.listeners.clear()
  }
}

export { COMPONENTS }
