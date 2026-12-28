import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { BlueprintService } from '../src/host/service.js'
import { runPlan } from '../src/host/forward.js'
import { createInitialTrace } from '../src/host/knowledge.js'
import { isHeavyReasoningModel, resolveFastRoute } from '../src/host/llm.js'
import { MockRunner } from '../src/host/mock.js'
import {
  checkForPluginUpdate,
  clearUpdateCache,
  compareSemver,
  detectDshRuntimeVersion,
  parseGithubSlug,
  satisfiesDshRange,
} from '../src/host/update.js'
import {
  clientStorageScopeKey,
  resolveToolScope,
  scopeStorageKey,
} from '../src/host/scope.js'
import { scanProject } from '../src/host/scanner.js'
import { evaluateCoverage } from '../src/host/intake.js'
import { inspectExportSafety, prepareHandoffBundle, renderProductPrd } from '../src/host/handoff.js'
import { readDrafts, saveDrafts, saveDraftBranch } from '../src/client/drafts.js'
import { readIdeas, updateIdeas } from '../src/client/ideas.js'
import { hasSeenOnboarding, markOnboardingSeen, onboardingStorageKey, resetOnboardingSeen } from '../src/client/onboarding.js'
import { classifyQuestions, readPlayFeedback, savePlayFeedback } from '../src/client/decisions.js'
import { buildHandoffPrompt, handoffZipUrl } from '../src/client/api.js'

function memStorage() {
  const m = new Map()
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  }
}

test('scopeStorageKey & clientStorageScopeKey prevent collisions for special-char and Chinese IDs', () => {
  const a = { mode: 'hosted', tenantId: 'corp', userId: 'alice@corp' }
  const b = { mode: 'hosted', tenantId: 'corp', userId: 'alice_corp' }
  const c = { mode: 'hosted', tenantId: '华清', userId: '张三' }
  const d = { mode: 'hosted', tenantId: '华清', userId: '李四' }

  assert.notEqual(scopeStorageKey(a), scopeStorageKey(b))
  assert.notEqual(scopeStorageKey(c), scopeStorageKey(d))
  assert.notEqual(clientStorageScopeKey(a), clientStorageScopeKey(b))
  assert.notEqual(clientStorageScopeKey(c), clientStorageScopeKey(d))

  assert.throws(
    () => resolveToolScope({}, { deploymentMode: 'hosted' }),
    (err) => err.status === 401,
  )
  const resolved = resolveToolScope(
    { principal: { tenantId: '华清', userId: '张三' } },
    { deploymentMode: 'hosted' },
  )
  assert.equal(resolved.mode, 'hosted')
  assert.equal(resolved.tenantId, '华清')
  assert.equal(resolved.userId, '张三')
})

test('hosted localStorage isolation never inherits legacy local drafts, and playFeedback persists per scope', () => {
  const storage = memStorage()
  saveDrafts({ kind: 'plan', plan: { title: '本地机密', input: '本地草稿' }, audit: { title: '', input: '' }, project: '' }, storage, 'local')
  updateIdeas({ title: '本地想法', input: '不要泄露给租户' }, false, storage, 'local')

  const hostedDrafts = readDrafts(storage, 'tenant-a')
  assert.equal(hostedDrafts.plan.input, '')
  assert.deepEqual(readIdeas(storage, 'tenant-a'), [])

  // Branch merge preserves concurrent edits to plan vs audit
  saveDraftBranch('plan', { title: 'P', input: 'plan text' }, storage, 'tenant-a')
  saveDraftBranch('audit', { title: 'A', input: 'audit text' }, storage, 'tenant-a')
  const merged = readDrafts(storage, 'tenant-a')
  assert.equal(merged.plan.input, 'plan text')
  assert.equal(merged.audit.input, 'audit text')

  // Play feedback persists & isolates by scope
  const t = { id: 'task-1' }
  savePlayFeedback(t, ['不要直接发邮件'], storage, 'tenant-a')
  assert.deepEqual(readPlayFeedback(t, storage, 'tenant-a'), ['不要直接发邮件'])
  assert.deepEqual(readPlayFeedback(t, storage, 'tenant-b'), [])

  // Hosted handoff prompt omits empty local path prefix
  const hostedPrompt = buildHandoffPrompt({ id: 'task-1', kind: 'plan', title: '测试', revision: 2, path: '' })
  assert.ok(!hostedPrompt.includes('/方案.md'))
  assert.ok(hostedPrompt.includes('task-1'))
  assert.equal(handoffZipUrl('task-1', true, 'tok123'), 'harness-blueprint/api/tasks/task-1/handoff/zip?confirmSensitive=1&confirmToken=tok123')
})

test('classifyQuestions preserves 0 business questions when only dev questions exist', () => {
  const task = {
    id: 't1',
    questions: [
      { id: 'q1', category: '设计', text: '接口速率限制是多少？' },
      { id: 'q2', category: '设计', text: '是否接入 Redis 缓存？' },
    ],
    enrichedQuestions: {
      users: [],
      devs: [
        { id: 'q1', plain: '接口速率限制是多少？', audience: 'dev', priorityRank: 2 },
        { id: 'q2', plain: '是否接入 Redis 缓存？', audience: 'dev', priorityRank: 2 },
      ],
    },
  }
  const { userQuestions, devQuestions } = classifyQuestions(task)
  assert.equal(userQuestions.length, 0)
  assert.equal(devQuestions.length, 2)
})

test('evaluateCoverage accepts concise 2-3 char Chinese facts without misclassifying conditional rules', () => {
  const cov = evaluateCoverage({
    goal: '做周报',
    users: '老板',
    core_loop: '读文档写草稿',
    boundaries: '不确定时转人工处理，绝不私自发邮件',
    deliverable: '周报',
    constraints: '暂定',
  })
  assert.equal(cov.status.goal, '已说明')
  assert.equal(cov.status.users, '已说明')
  assert.equal(cov.status.boundaries, '已说明')
  assert.equal(cov.status.constraints, '用户不确定')
  assert.equal(cov.ready, true)
})

test('inspectExportSafety catches JSON secrets and /Volumes paths, and handoff enforces completion & ancestor chain', async () => {
  const hits = inspectExportSafety([
    { name: 'test.md', content: '{"apiKey": "superSecretToken12345"}\npath: /Volumes/CorpDrive/secret.txt' },
  ])
  assert.ok(hits.some((h) => /密钥|Secret/i.test(h.reason)))
  assert.ok(hits.some((h) => /路径/.test(h.reason)))

  const tmpDir = await mkdtemp(join(tmpdir(), 'hb-handoff-'))
  try {
    await writeFile(join(tmpDir, '方案.md'), '# draft')
    await assert.rejects(
      () => prepareHandoffBundle({
        task: { id: 't-fail', status: 'failed', title: '未完成', kind: 'plan', revision: 1 },
        taskDir: tmpDir,
        plan: { components: [] },
      }),
      (err) => err.status === 400 || err.status === 409,
    )

    await writeFile(join(tmpDir, 'input.md'), '做一个周报助手')
    const historyTasks = [
      { id: 'v1', revision: 1, status: 'completed', created: 1, clarification: {} },
      { id: 'v2', revision: 2, status: 'completed', created: 2, clarification: { notes: 'V2 修改', answers: [{ id: 'q1', text: '给谁用？', answer: '给销售团队用' }] } },
      { id: 'v3', revision: 3, status: 'completed', created: 3, clarification: { notes: 'V3 修改', answers: [] } },
    ]
    const plan = { components: [{ id: 's01', name: '循环', decision: '必选', reason: '基础' }], facts: {} }
    const prd = renderProductPrd(plan, { id: 'v3', revision: 3, title: '测试蓝图' }, '做一个周报助手', historyTasks)
    assert.match(prd, /给销售团队用/)

    const bundle = await prepareHandoffBundle({
      task: { id: 'v3', status: 'completed', title: '测试蓝图', kind: 'plan', revision: 3, parent_id: 'v2' },
      taskDir: tmpDir,
      plan,
      historyTasks,
    })
    assert.ok(bundle.safetyToken && bundle.safetyToken.length >= 8)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('scanner detects .mjs files, ctx.get(llm), package.json bin, and counts actually-read files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hb-scan-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'demo', bin: { demo: './cli.mjs' } }))
    await writeFile(join(dir, 'cli.mjs'), "const llm = ctx.get?.('llm')\nllm.prepareCall({ model: 'x' })\n")
    const inv = await scanProject(dir)
    assert.equal(inv.file_count, 2)
    assert.ok(Object.values(inv.llm_sdks).flat().some((s) => s.includes('cli.mjs')))
    assert.ok(inv.entry_points.some((s) => s.includes('package.json')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('service enforces confirmToken mismatch, concurrent start lock, resume budget override, and import running->interrupted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hb-svc-'))
  try {
    const svc = new BlueprintService(
      { logger: () => ({ info() {}, warn() {}, error() {} }) },
      { dataDir: dir, deploymentMode: 'local', allowLocalPaths: true },
    )

    // Start a mock task and verify it completes with plain-questions & valid confirmToken check
    const created = await svc.createTask(
      { kind: 'plan', title: '测试蓝图', input: '帮团队整理周报，发送前需人工确认，密钥 sk-1234567890abcdefghijklmnop', mock: true },
      { interactiveMockDelay: 5 },
    )
    // Concurrent start in same scope must be rejected with 409 while first is running
    await assert.rejects(
      () => svc.createTask({ kind: 'plan', title: '并发测试', input: '并发输入', mock: true }, { interactiveMockDelay: 5 }),
      (err) => err.status === 409,
    )
    // Wait for completion
    for (let i = 0; i < 60; i++) {
      const snap = await svc.readTask(created.id, true)
      if (snap.status === 'completed') break
      await new Promise((r) => setTimeout(r, 30))
    }
    const done = await svc.readTask(created.id, true)
    assert.equal(done.status, 'completed')
    assert.ok(Array.isArray(done.enrichedQuestions?.users))

    const preview = await svc.getHandoffPreview(created.id)
    assert.ok(preview.safetyWarnings.length > 0)
    assert.ok(preview.safetyToken)
    await assert.rejects(
      () => svc.buildHandoffZip(created.id, undefined, { confirmSensitive: true, confirmToken: 'wrong-token' }),
      (err) => err.status === 409,
    )
    const zip = await svc.buildHandoffZip(created.id, undefined, { confirmSensitive: true, confirmToken: preview.safetyToken })
    assert.ok(zip.buffer.length > 100)

    // Import converts running status to interrupted
    const importSrc = join(dir, 'legacy-import')
    const runDir = join(importSrc, '20261224-000001-abcdef')
    await mkdir(runDir, { recursive: true })
    await writeFile(join(runDir, '.web-task.json'), JSON.stringify({ id: '20261224-000001-abcdef', kind: 'plan', title: '中断测试', status: 'running', created: 100 }))
    const imported = await svc.importFromDirectory(importSrc)
    assert.equal(imported.imported, 1)
    const importedTask = await svc.readTask('20261224-000001-abcdef', false)
    assert.equal(importedTask.status, 'interrupted')

    // Resume rejects hosted audit resume when local paths disabled
    const hostedSvc = new BlueprintService(
      { logger: () => ({ info() {}, warn() {}, error() {} }) },
      { dataDir: join(dir, 'hosted'), deploymentMode: 'hosted', allowLocalPaths: false },
    )
    const scope = { mode: 'hosted', tenantId: 'corp', userId: 'u1' }
    const auditRun = join(hostedSvc._runsDirFor(scope), '20261224-000002-abcdef')
    await mkdir(auditRun, { recursive: true })
    await writeFile(join(auditRun, '.web-task.json'), JSON.stringify({
      id: '20261224-000002-abcdef', kind: 'audit', title: '托管体检', status: 'interrupted', project: dir, scope,
    }))
    await assert.rejects(
      () => hostedSvc.resumeTask('20261224-000002-abcdef', { scope }),
      (err) => err.status === 403,
    )

    // Corrupted task JSON in one run directory must NOT crash listTasks
    const corruptDir = join(svc._runsDirFor(), '20261224-000003-corrupt')
    await mkdir(corruptDir, { recursive: true })
    await writeFile(join(corruptDir, 'plan.json'), JSON.stringify({ title: '坏数据', components: { notAnArray: true }, unknowns: 42 }))
    const listed = await svc.listTasks()
    assert.ok(Array.isArray(listed) && listed.length >= 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Codex P0/P1 regressions: totalTokens() clamp, JDBC non-false-positive, JSON special-char password, deduped questions, cross-instance lease', async () => {
  // 1. DshLlmRunner clamps requested maxTokens using budget.totalTokens() (not NaN)
  const { Budget, DshLlmRunner } = await import('../src/host/llm.js')
  let capturedMaxTokens = null
  const budget = new Budget({ maxCalls: 5, maxTokens: 1000 })
  budget.record('extract', 400, 200)
  const runner = new DshLlmRunner({
    get(k) {
      if (k !== 'llm') return null
      return {
        async prepareCall(cfg) {
          capturedMaxTokens = cfg.maxTokens
          return {
            config: cfg,
            async *stream() {
              yield { type: 'text_delta', text: 'ok' }
              yield { type: 'message_end', usage: { inputTokens: 10, outputTokens: 10 } }
            },
          }
        },
      }
    },
  }, { route: { provider: 'test', model: 'm' }, budget, maxTokens: 16000 })
  await runner.completeText('t', 'sys', 'user')
  assert.equal(capturedMaxTokens, 400)

  // 2. JDBC connection.prepareCall is NOT misclassified as DeepSeek Harness LLM SDK; package.json scripts.start IS detected
  const scanDir = await mkdtemp(join(tmpdir(), 'hb-jdbc-'))
  try {
    await writeFile(join(scanDir, 'Repo.java'), 'CallableStatement st = connection.prepareCall("{call foo()}");\n')
    await writeFile(join(scanDir, 'package.json'), JSON.stringify({ name: 'app', scripts: { start: 'node index.js' } }))
    const inv = await scanProject(scanDir)
    assert.equal(inv.llm_sdks['deepseek-harness'], undefined)
    assert.ok(inv.entry_points.includes('package.json'))
  } finally {
    await rm(scanDir, { recursive: true, force: true })
  }

  // 3. JSON password with special chars in body AND title is detected & never leaked into archive filename
  const specialHits = inspectExportSafety([{ name: 'a.md', content: '{"password":"Abc!23456789"}' }])
  assert.ok(specialHits.length > 0)
  const tmpDir = await mkdtemp(join(tmpdir(), 'hb-title-secret-'))
  try {
    await writeFile(join(tmpDir, '方案.md'), '# 安全方案')
    const bundle = await prepareHandoffBundle({
      task: { id: 't1', status: 'completed', kind: 'plan', revision: 1, title: '{"password":"Abc!23456789"}' },
      taskDir: tmpDir,
      plan: { components: [] },
    })
    assert.ok(!bundle.filename.includes('Abc'))
    assert.ok(!bundle.rootDir.includes('Abc'))
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }

  // 4. Merged/deduplicated questions in enrichedQuestions are NOT resurrected into userQuestions
  const deduped = classifyQuestions({
    id: 't-dedup',
    questions: [
      { id: 'q1', category: '设计', text: '重复技术题 A' },
      { id: 'q2', category: '设计', text: '重复技术题 B' },
    ],
    enrichedQuestions: {
      users: [],
      devs: [{ id: 'q1', plain: '合并后的技术题', audience: 'dev', merged: ['q2'] }],
    },
  })
  assert.equal(deduped.userQuestions.length, 0)
  assert.equal(deduped.devQuestions.length, 1)

  // 5. Cross-instance scope lease blocks second hosted replica from concurrently starting a task for the same user
  const sharedDir = await mkdtemp(join(tmpdir(), 'hb-multi-'))
  try {
    const scope = { mode: 'hosted', tenantId: 'corp', userId: 'alice' }
    const replicaA = new BlueprintService({ logger: () => ({ info() {}, warn() {}, error() {} }) }, { dataDir: sharedDir, deploymentMode: 'hosted' })
    const replicaB = new BlueprintService({ logger: () => ({ info() {}, warn() {}, error() {} }) }, { dataDir: sharedDir, deploymentMode: 'hosted' })
    const created = await replicaA.createTask({ kind: 'plan', title: '副本A任务', input: '帮我做周报', mock: true }, { interactiveMockDelay: 80, scope })
    await assert.rejects(
      () => replicaB.createTask({ kind: 'plan', title: '副本B并发', input: '并发输入', mock: true }, { interactiveMockDelay: 10, scope }),
      (err) => err.status === 409,
    )
    await replicaA.waitForTask(created.id, undefined, scope)
  } finally {
    await rm(sharedDir, { recursive: true, force: true })
  }
})

test('renameTask updates single or grouped versions safely and deleteTasks handles batch delete + active skip + scope isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hb-manage-'))
  try {
    const svc = new BlueprintService(
      { logger: () => ({ info() {}, warn() {}, error() {} }) },
      { dataDir: dir, deploymentMode: 'local', allowLocalPaths: true },
    )
    const v1 = await svc.createTask({ kind: 'plan', title: '原始名称', input: '帮产品团队做周报汇总', mock: true }, { interactiveMockDelay: 5 })
    await svc.waitForTask(v1.id)
    const v2 = await svc.refineTask(v1.id, { notes: '补充导出格式' }, { interactiveMockDelay: 5 })
    await svc.waitForTask(v2.id)
    const other = await svc.createTask({ kind: 'plan', title: '另一份蓝图', input: '内部知识库问答助手', mock: true }, { interactiveMockDelay: 5 })
    await svc.waitForTask(other.id)

    // Empty title rejected
    await assert.rejects(() => svc.renameTask(v2.id, { title: '   ' }), (err) => err.status === 400)

    // Group rename updates both V1 and V2 while preserving · 第2版 suffix
    const renamed = await svc.renameTask(v2.id, { title: '竞品周报助手', applyToGroup: true })
    assert.equal(renamed.updatedIds.length, 2)
    assert.equal((await svc.readTask(v1.id, false)).title, '竞品周报助手')
    assert.equal((await svc.readTask(v2.id, false)).title, '竞品周报助手 · 第2版')

    // Single-version rename updates only V1
    await svc.renameTask(v1.id, { title: '初代周报草稿', applyToGroup: false })
    assert.equal((await svc.readTask(v1.id, false)).title, '初代周报草稿')
    assert.equal((await svc.readTask(v2.id, false)).title, '竞品周报助手 · 第2版')

    // Batch delete deletes completed tasks, skips running and missing tasks cleanly
    const liveTask = await svc.createTask({ kind: 'plan', title: '运行中任务', input: '正在生成中不要删', mock: true }, { interactiveMockDelay: 60 })
    const batch = await svc.deleteTasks([v1.id, v2.id, liveTask.id, 'nonexistent-id'])
    assert.deepEqual(batch.deletedIds.sort(), [v1.id, v2.id].sort())
    assert.equal(batch.deletedCount, 2)
    assert.equal(batch.skipped.length, 2)
    await svc.waitForTask(liveTask.id)

    const remaining = await svc.listTasks()
    assert.deepEqual(remaining.map((t) => t.id).sort(), [other.id, liveTask.id].sort())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('speed modes (fast/standard/deep), fast helper model routing, and non-blocking background plain rewrite', async () => {
  // 1. Heavy model detection & fast sibling lookup
  assert.equal(isHeavyReasoningModel('deepseek-v4-pro'), true)
  assert.equal(isHeavyReasoningModel('deepseek-reasoner'), true)
  assert.equal(isHeavyReasoningModel('deepseek-flash'), false)
  assert.equal(isHeavyReasoningModel('deepseek-chat'), false)

  const fakeCtx = {
    get(name) {
      if (name === 'llm') {
        return {
          async listModels(provider) {
            if (provider === 'deepseek-official') {
              return [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }, { id: 'deepseek-chat' }]
            }
            return [{ id: 'only-pro' }]
          },
        }
      }
      return null
    },
  }
  const fastHit = await resolveFastRoute(fakeCtx, { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
  assert.equal(fastHit?.model, 'deepseek-flash')
  assert.equal(await resolveFastRoute(fakeCtx, { provider: 'deepseek-official', model: 'deepseek-flash' }), null)
  assert.equal(await resolveFastRoute(fakeCtx, { provider: 'other', model: 'only-pro' }), null)

  // 2. Fast mode trace & 2-call pipeline execution
  const fastTrace = createInitialTrace('plan', false, { speedMode: 'fast' })
  const fastMap = Object.fromEntries(fastTrace.map((n) => [n.id, n]))
  assert.equal(fastMap.extract.included, true)
  assert.equal(fastMap.extract.label, '拆解与建模')
  assert.equal(fastMap.model.included, false)
  assert.equal(fastMap.review.included, false)
  assert.equal(fastMap.design.included, true)

  const dir = await mkdtemp(join(tmpdir(), 'hb-speed-'))
  try {
    const fastRunner = new MockRunner()
    const { plan: fastPlan } = await runPlan('帮产品经理每周汇总竞品动态，发团队前先确认。', fastRunner, join(dir, 'fast'), {
      speedMode: 'fast',
    })
    assert.deepEqual(fastRunner.calls, ['extract_model', 'design'])
    assert.equal(fastPlan.speed_mode, 'fast')
    assert.equal(fastPlan.review.skipped, true)
    assert.equal(fastPlan.review.ok, true)

    // 3. Standard mode routes lightweight model/review stages to helperRunner; deep mode keeps all on primary
    const primaryStd = new MockRunner()
    const helperStd = new MockRunner()
    helperStd.name = 'fast-helper'
    helperStd.model = 'deepseek-official/deepseek-flash'
    await runPlan('帮销售团队总结拜访记录并生成跟进清单。', primaryStd, join(dir, 'std'), {
      speedMode: 'standard',
      helperRunner: helperStd,
    })
    assert.deepEqual(primaryStd.calls, ['extract', 'design'])
    assert.deepEqual(helperStd.calls, ['model', 'review'])

    const primaryDeep = new MockRunner()
    const helperDeep = new MockRunner()
    await runPlan('帮销售团队总结拜访记录并生成跟进清单。', primaryDeep, join(dir, 'deep'), {
      speedMode: 'deep',
      helperRunner: helperDeep,
    })
    assert.deepEqual(helperDeep.calls, [])
    assert.equal(primaryDeep.calls.includes('model'), true)
    assert.equal(primaryDeep.calls.includes('review'), true)

    // 4. Non-blocking background plain rewrite does not block task completion & aborts cleanly on delete
    let plainStarted = false
    let plainAborted = false
    const mockBase = new MockRunner()
    const mockCtx = {
      logger: () => ({ info() {}, warn() {}, error() {} }),
      get(name) {
        if (name === 'agentDefaultModel') {
          return { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }) }
        }
        if (name === 'llm') {
          return {
            async listProviders() { return [{ id: 'deepseek-official', name: 'DeepSeek' }] },
            async listModels() { return [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] },
            async prepareCall(opts, signal) {
              return {
                config: opts,
                async *stream(args) {
                  const prompt = String(args.messages?.[0]?.content?.[0]?.text || '')
                  const isPlain = prompt.includes('待确认问题（前面的数字是编号）')
                  if (isPlain) {
                    plainStarted = true
                    await new Promise((resolvePromise, reject) => {
                      const t = setTimeout(resolvePromise, 5000)
                      signal?.addEventListener('abort', () => {
                        clearTimeout(t)
                        plainAborted = true
                        reject(new DOMException('Aborted', 'AbortError'))
                      }, { once: true })
                    })
                    yield { type: 'text-delta', text: JSON.stringify({ items: [] }) }
                    yield { type: 'finish', reason: { kind: 'stop' } }
                    return
                  }
                  const stage = prompt.includes('需求拆解与领域建模') ? 'extract_model'
                    : prompt.includes('阶段：架构设计') ? 'design'
                      : prompt.includes('阶段：领域建模') ? 'model'
                        : prompt.includes('阶段：独立审稿') ? 'review'
                          : 'extract'
                  const res = await mockBase.complete(stage, '', prompt)
                  yield { type: 'text-delta', text: JSON.stringify(res.data) }
                  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } }
                  yield { type: 'finish', reason: { kind: 'stop' } }
                },
              }
            },
          }
        }
        return null
      },
    }
    const svc = new BlueprintService(mockCtx, { dataDir: join(dir, 'svc'), deploymentMode: 'local' })
    const t0 = Date.now()
    const created = await svc.createTask({ kind: 'plan', title: '极速测试', input: '帮 HR 筛选简历并打分', speed_mode: 'fast', mock: false })
    const done = await svc.waitForTask(created.id)
    const elapsed = Date.now() - t0
    assert.equal(done.status, 'completed')
    assert.equal(done.speed_mode, 'fast')
    assert.ok(elapsed < 2500, `Expected immediate completion without waiting for 5s plain rewrite, got ${elapsed}ms`)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(plainStarted, true)
    await svc.deleteTask(created.id)
    assert.equal(plainAborted, true)
    await svc.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('onboarding tour persistence isolates scopes and tolerates restricted storage', () => {
  const storage = memStorage()
  assert.equal(onboardingStorageKey('local'), 'hb_onboarding_v1:local')
  assert.equal(hasSeenOnboarding(storage, 'local'), false)
  assert.equal(hasSeenOnboarding(storage, 'corp__alice'), false)

  assert.equal(markOnboardingSeen(storage, 'local'), true)
  assert.equal(hasSeenOnboarding(storage, 'local'), true)
  assert.equal(hasSeenOnboarding(storage, 'corp__alice'), false)

  assert.equal(resetOnboardingSeen(storage, 'local'), true)
  assert.equal(hasSeenOnboarding(storage, 'local'), false)

  const broken = {
    getItem() { throw new Error('blocked') },
    setItem() { throw new Error('blocked') },
    removeItem() { throw new Error('blocked') },
  }
  assert.equal(hasSeenOnboarding(broken, 'local'), true)
  assert.equal(markOnboardingSeen(broken, 'local'), false)
})

test('plugin version checker compares semver, filters index.json by running DSH version, falls back cleanly, and stays offline-safe', async () => {
  // SemVer 2.0.0 comparison (including numeric vs alpha prereleases)
  assert.equal(compareSemver('1.0.1', '1.0.0'), 1)
  assert.equal(compareSemver('v1.2.0', '1.1.9'), 1)
  assert.equal(compareSemver('1.0.1-beta.1', '1.0.1'), -1)
  assert.equal(compareSemver('0.2.3-alpha.10', '0.2.3-alpha.2'), 1)
  assert.equal(compareSemver('0.4.0-rc.1', '0.4.0-0'), 1)
  assert.equal(compareSemver('1.0.2-dsh023.1', '1.0.2'), -1)
  assert.equal(compareSemver('1.0.1', '1.0.1'), 0)

  // DSH engines.dsh range matching (mirrors dsh-app-boot includePrerelease semantics)
  assert.equal(satisfiesDshRange('0.3.0-rc.3', '^0.3.0-rc.3'), true)
  assert.equal(satisfiesDshRange('0.4.0-rc.1', '^0.3.0-rc.3'), false)
  assert.equal(satisfiesDshRange('0.2.3-alpha.4', '^0.3.0-rc.3'), false)
  assert.equal(satisfiesDshRange('0.3.0-rc.3', '>=0.3.0-rc.3 <0.5.0'), true)
  assert.equal(satisfiesDshRange('0.4.0-rc.1', '>=0.3.0-rc.3 <0.5.0'), true)
  assert.equal(satisfiesDshRange('0.5.0', '>=0.3.0-rc.3 <0.5.0'), false)
  assert.equal(satisfiesDshRange('0.2.3-alpha.4', '>=0.2.3-alpha.4 <0.4.0-0'), true)
  assert.equal(satisfiesDshRange('0.4.0-rc.1', '>=0.2.3-alpha.4 <0.4.0-0'), false)
  assert.equal(satisfiesDshRange('0.4.0-rc.1', 'workspace:*'), false)
  assert.equal(satisfiesDshRange('0.4.0-rc.1', undefined), true)

  // Detect running DSH runtime version from ctx.get('pluginPackages')
  const mockCtx = {
    get(key) {
      if (key !== 'pluginPackages') return null
      return { packageOf: (name) => (name === '@deepseek-ai/dsh-app-boot' ? { version: '0.3.0-rc.3' } : null) }
    },
  }
  assert.equal(detectDshRuntimeVersion({ ctx: mockCtx }), '0.3.0-rc.3')

  assert.equal(parseGithubSlug('https://github.com/lizilong0326/dsh-harness-blueprint.git')?.slug, 'lizilong0326/dsh-harness-blueprint')
  assert.equal(parseGithubSlug('github:lizilong0326/dsh-harness-blueprint#v1.0.1')?.slug, 'lizilong0326/dsh-harness-blueprint')

  const mockIndex = {
    format: 1,
    plugins: [{
      name: 'dsh-harness-blueprint',
      versions: [
        {
          version: '2.0.0',
          publishTimestamp: 1798500000,
          source: { type: 'git', url: 'https://github.com/lizilong0326/dsh-harness-blueprint', commit: 'a'.repeat(40) },
          engines: { dsh: '>=0.5.0 <0.6.0' },
        },
        {
          version: '1.0.4',
          publishTimestamp: 1798400000,
          source: { type: 'git', url: 'https://github.com/lizilong0326/dsh-harness-blueprint', commit: 'b'.repeat(40) },
          engines: { dsh: '>=0.3.0-rc.3 <0.5.0' },
        },
        {
          version: '1.0.2-dsh023.1',
          publishTimestamp: 1798200000,
          source: { type: 'git', url: 'https://github.com/lizilong0326/dsh-harness-blueprint', commit: 'c'.repeat(40) },
          engines: { dsh: '>=0.2.3-alpha.4 <0.4.0-0' },
        },
      ],
    }],
  }

  // 1a. DSH 0.4.0-rc.1 user on 1.0.2 gets compatible 1.0.4 (skips incompatible 2.0.0) with release notes
  clearUpdateCache()
  const res040 = await checkForPluginUpdate({
    currentVersion: '1.0.2',
    dshVersion: '0.4.0-rc.1',
    repoUrl: 'https://github.com/lizilong0326/dsh-harness-blueprint.git',
    force: true,
    fetchFn: async (url) => {
      if (url.endsWith('/index.json')) return { ok: true, async json() { return mockIndex } }
      if (url.includes('/releases/tags/v1.0.4')) {
        return {
          ok: true,
          async json() {
            return {
              tag_name: 'v1.0.4',
              body: '- 按本机 DSH 版本自动过滤更新提醒',
              html_url: 'https://github.com/lizilong0326/dsh-harness-blueprint/releases/tag/v1.0.4',
            }
          },
        }
      }
      return { ok: false, status: 404 }
    },
  })
  assert.equal(res040.ok, true)
  assert.equal(res040.hasUpdate, true)
  assert.equal(res040.latestVersion, '1.0.4')
  assert.equal(res040.incompatibleLatest, '2.0.0')
  assert.equal(res040.installSpec, 'github:lizilong0326/dsh-harness-blueprint#v1.0.4')
  assert.ok(res040.releaseNotes.includes('自动过滤'))

  // 1b. DSH 0.3.0-rc.3 user ALREADY on 1.0.4 is NOT nagged about incompatible 2.0.0 (>=0.5.0)
  clearUpdateCache()
  const resAlreadyLatest = await checkForPluginUpdate({
    ctx: mockCtx,
    currentVersion: '1.0.4',
    repoUrl: 'https://github.com/lizilong0326/dsh-harness-blueprint.git',
    force: true,
    fetchFn: async (url) => {
      if (url.endsWith('/index.json')) return { ok: true, async json() { return mockIndex } }
      throw new Error(`should not fetch fallback URL when index.json resolved: ${url}`)
    },
  })
  assert.equal(resAlreadyLatest.ok, true)
  assert.equal(resAlreadyLatest.hasUpdate, false)
  assert.equal(resAlreadyLatest.latestVersion, '1.0.4')
  assert.equal(resAlreadyLatest.incompatibleLatest, '2.0.0')
  assert.equal(resAlreadyLatest.dshRuntimeVersion, '0.3.0-rc.3')

  // 1c. DSH 0.2.3-alpha.4 user on 1.0.1 receives ONLY compatible prerelease 1.0.2-dsh023.1
  clearUpdateCache()
  const res023 = await checkForPluginUpdate({
    currentVersion: '1.0.1',
    dshVersion: '0.2.3-alpha.4',
    repoUrl: 'https://github.com/lizilong0326/dsh-harness-blueprint.git',
    force: true,
    fetchFn: async (url) => {
      if (url.endsWith('/index.json')) return { ok: true, async json() { return mockIndex } }
      return { ok: false, status: 404 }
    },
  })
  assert.equal(res023.ok, true)
  assert.equal(res023.hasUpdate, true)
  assert.equal(res023.latestVersion, '1.0.2-dsh023.1')
  assert.equal(res023.installSpec, `github:lizilong0326/dsh-harness-blueprint#${'c'.repeat(40)}`)

  // 2. Fallback to GitHub Releases + main package.json when index.json is unavailable
  clearUpdateCache()
  const resFallback = await checkForPluginUpdate({
    currentVersion: '1.0.0',
    dshVersion: '0.4.0-rc.1',
    repoUrl: 'https://github.com/lizilong0326/dsh-harness-blueprint.git',
    force: true,
    fetchFn: async (url) => {
      if (url.endsWith('/index.json')) return { ok: false, status: 404 }
      if (url.includes('/releases/latest')) return { ok: false, status: 404 }
      return { ok: true, async json() { return { version: '1.0.3', engines: { dsh: '>=0.3.0-rc.3 <0.5.0' } } } }
    },
  })
  assert.equal(resFallback.hasUpdate, true)
  assert.equal(resFallback.latestVersion, '1.0.3')
  assert.equal(resFallback.installSpec, 'github:lizilong0326/dsh-harness-blueprint#main')

  // 3. Offline / network error degrades silently without throwing
  clearUpdateCache()
  const resOffline = await checkForPluginUpdate({
    currentVersion: '1.0.1',
    repoUrl: 'https://github.com/lizilong0326/dsh-harness-blueprint.git',
    force: true,
    fetchFn: async () => { throw new Error('network down') },
  })
  assert.equal(resOffline.ok, false)
  assert.equal(resOffline.hasUpdate, false)

  // 4. Hosted deployment mode disables desktop self-update badge
  const resHosted = await checkForPluginUpdate({
    config: { deploymentMode: 'hosted' },
    currentVersion: '1.0.0',
    fetchFn: async () => { throw new Error('should not fetch in hosted mode') },
  })
  assert.equal(resHosted.disabled, true)
  assert.equal(resHosted.hasUpdate, false)
})
