import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { runPlan } from '../src/host/forward.js'
import { apply, name as pluginName } from '../src/host/index.js'
import { createInitialTrace, formatTemplate } from '../src/host/knowledge.js'
import { Budget, BudgetExceeded, DshLlmRunner, StageOutputInvalid, extractJson } from '../src/host/llm.js'
import { MockRunner } from '../src/host/mock.js'
import { runAudit } from '../src/host/reverse.js'
import { selectComponents } from '../src/host/rules.js'
import { EXTRACT_SCHEMA, FEATURE_IDS, coerceStageOutput } from '../src/host/schema.js'
import { BlueprintService } from '../src/host/service.js'

const PLAN_SECTIONS = [
  '待确认清单', 'Step 1 · 需求拆解', 'Step 2 · 领域建模', 'Step 3 · 组件选型',
  '分层架构图', '工具清单', '系统提示词草案', '安全边界与降级策略', '独立审稿意见',
]
const AUDIT_SECTIONS = [
  '一句话判定', '它现在是什么', '组件差距表', '五要素空位', '六条验收标准', '建议下一步', '证据附录',
]

function makeAllFeatures(overrides = {}) {
  return Object.fromEntries(
    FEATURE_IDS.map((id) => [id, overrides[id] || { value: 'no', evidence: '未需要' }]),
  )
}

async function withTmpDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-hb-test-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('formatTemplate handles Python-style braces without corrupting JSON values', () => {
  const out = formatTemplate('{{"k": "{val}"}}', { val: '{"nested": 1}' })
  assert.equal(out, '{"k": "{"nested": 1}"}')
})

test('extractJson handles fenced blocks, prose, and rejects malformed output', () => {
  assert.deepEqual(extractJson('```json\n{"a": 1, "b": "{x}"}\n```'), { a: 1, b: '{x}' })
  assert.deepEqual(extractJson('Here it is: {"ok": true} thanks'), { ok: true })
  assert.throws(() => extractJson('no json here'), StageOutputInvalid)
  assert.throws(() => extractJson('{"unclosed": 1'), StageOutputInvalid)
})

test('forward rule regression: minimum set, optional components, and s15 threshold', () => {
  const minimal = Object.fromEntries(selectComponents(makeAllFeatures()).map((d) => [d.id, d.decision]))
  assert.equal(minimal.s01, '必选')
  assert.equal(minimal.s02, '必选')
  assert.equal(minimal.s03, '放弃')
  assert.equal(minimal.s15, '放弃')

  const rich = Object.fromEntries(
    selectComponents(makeAllFeatures({
      destructive_ops: { value: 'yes', evidence: '需人工确认' },
      multi_step: { value: 'yes', evidence: '多步执行' },
      large_knowledge: { value: 'yes', evidence: '查规范库' },
      scheduled: { value: 'later', evidence: '二期支持定时' },
    })).map((d) => [d.id, d.decision]),
  )
  assert.equal(rich.s03, '必选')
  assert.equal(rich.s05, '必选')
  assert.equal(rich.s07, '必选')
  assert.equal(rich.s12, '二期')
  assert.equal(rich.s15, '必选')
})

test('self-contained forward & reverse mock pipelines produce all required sections and signals', async () => {
  await withTmpDir(async (tmp) => {
    const inputs = [
      '帮产品团队每周整理竞品更新，自动发给团队前必须人工确认，支持记住关注清单。',
      '面向一线客服的售后知识库问答助手，需按需查手册，不能乱承诺赔付，需审计记录。',
      '帮研发把需求拆解为多步骤任务清单，支持断点续跑和外部 MCP 工具。',
    ]
    for (let i = 0; i < inputs.length; i += 1) {
      const { plan, docPath } = await runPlan(inputs[i], new MockRunner(), join(tmp, `fwd-${i}`))
      const content = await readFile(docPath, 'utf8')
      for (const sec of PLAN_SECTIONS) assert.ok(content.includes(sec), `plan ${i} missing section ${sec}`)
      assert.equal(plan.components.length, 17)
      assert.ok(plan.suitability?.label)
      assert.ok(Array.isArray(plan.design?.testing))
    }

    // Create a self-contained miniature Agent project to audit
    const sampleProj = join(tmp, 'sample-agent')
    await mkdir(join(sampleProj, 'src'), { recursive: true })
    await writeFile(join(sampleProj, 'README.md'), '# Sample Agent\nRuns a tool loop with permissions.\n', 'utf8')
    await writeFile(
      join(sampleProj, 'src', 'agent.py'),
      [
        'from anthropic import Anthropic',
        'TOOL_HANDLERS = {"search": lambda x: x}',
        'def check_permission(path):',
        '    return "deny" not in path',
        'def agent_loop(messages):',
        '    while True:',
        '        break',
      ].join('\n'),
      'utf8',
    )

    const outDir = join(tmp, 'rev-sample')
    const { audit, docPath } = await runAudit(sampleProj, new MockRunner(), outDir)
    const content = await readFile(docPath, 'utf8')
    for (const sec of AUDIT_SECTIONS) assert.ok(content.includes(sec), `audit missing section ${sec}`)
    assert.notEqual(audit.inventory.components.s01.strength, 'none')
    assert.notEqual(audit.inventory.components.s02.strength, 'none')
    assert.notEqual(audit.inventory.components.s03.strength, 'none')
    assert.ok('anthropic' in audit.inventory.llm_sdks)
    await stat(join(outDir, '本该有的PRD.md'))
  })
})

test('createInitialTrace highlights exact included steps for plan vs audit', () => {
  const planTrace = createInitialTrace('plan', false)
  const planMap = Object.fromEntries(planTrace.map((n) => [n.id, n.status]))
  assert.equal(planMap.scanner, 'skipped')
  assert.equal(planMap.infer, 'skipped')
  assert.equal(planMap.extract, 'planned')
  assert.equal(planMap.model, 'planned')
  assert.equal(planMap.rules, 'planned')
  assert.equal(planMap.design, 'planned')
  assert.equal(planMap.review, 'planned')
  assert.equal(planMap.design_retry, 'conditional')
  assert.equal(planMap.review_retry, 'conditional')
  assert.equal(planMap.audit_review, 'skipped')
  assert.equal(planMap.render, 'planned')

  const auditNoPrd = Object.fromEntries(createInitialTrace('audit', false).map((n) => [n.id, n.status]))
  assert.equal(auditNoPrd.scanner, 'planned')
  assert.equal(auditNoPrd.infer, 'planned')
  assert.equal(auditNoPrd.extract, 'skipped')
  assert.equal(auditNoPrd.model, 'skipped')
  assert.equal(auditNoPrd.audit_review, 'planned')

  const auditWithPrd = Object.fromEntries(createInitialTrace('audit', true).map((n) => [n.id, n.status]))
  assert.equal(auditWithPrd.extract, 'planned')
})

test('DshLlmRunner streams, tracks usage including cache tokens, coerces features, retries invalid JSON, and enforces budget', async () => {
  let attempt = 0
  const fakeCtx = {
    get(key) {
      if (key === 'llm') {
        return {
          async prepareCall(cfg) {
            return {
              config: cfg,
              async *stream() {
                attempt += 1
                if (attempt === 1) {
                  yield { type: 'text-delta', text: 'not valid json' }
                  yield { type: 'usage', usage: { inputTokens: 100, cacheReadTokens: 400, cacheWriteTokens: 50, outputTokens: 20 } }
                  yield { type: 'finish', reason: { kind: 'stop' } }
                  return
                }
                const valid = {
                  title: 'Demo',
                  one_liner: 'One line',
                  facts: Object.fromEntries(['goal', 'users', 'core_loop', 'deliverable', 'boundaries', 'constraints'].map((k) => [k, { value: 'v', status: '明确' }])),
                  features: {
                    ...makeAllFeatures(),
                    s03: 'yes', // component alias + bare string -> coerced cleanly!
                  },
                  unknowns: [],
                }
                delete valid.features.destructive_ops
                yield { type: 'text-delta', text: JSON.stringify(valid) }
                yield { type: 'usage', usage: { inputTokens: 150, cacheReadTokens: 200, outputTokens: 60 } }
                yield { type: 'finish', reason: { kind: 'stop' } }
              },
            }
          },
        }
      }
      return undefined
    },
  }
  const budget = new Budget({ maxCalls: 5, maxTokens: 10000 })
  const runner = new DshLlmRunner(fakeCtx, { route: { provider: 'deepseek-account', model: 'deepseek-flash' }, budget })
  const res = await runner.complete('extract', 'sys', 'prompt', EXTRACT_SCHEMA)
  assert.equal(attempt, 2)
  assert.equal(res.data.title, 'Demo')
  assert.equal(res.data.features.destructive_ops.value, 'yes')
  assert.equal(budget.calls, 2)
  // 100 + 400 + 50 + 150 + 200 = 900 total input tokens (including cache!)
  assert.equal(budget.inputTokens, 900)
  assert.equal(budget.cacheReadTokens, 600)
  assert.equal(budget.cacheWriteTokens, 50)
  assert.equal(budget.outputTokens, 80)

  // Missing 14 features fails validation even after coercion
  const emptyCoerced = coerceStageOutput('extract', { features: {} })
  assert.deepEqual(emptyCoerced.features, {})

  const tight = new Budget({ maxCalls: 1, maxTokens: 10000 })
  tight.record('x', 10, 10)
  assert.throws(() => tight.check(), BudgetExceeded)
})

test('BlueprintService: plan, refine, import, component doc, and resume cache', async () => {
  await withTmpDir(async (tmp) => {
    const fakeCtx = { get: () => undefined }
    const legacyOut = join(tmp, 'legacy-out')
    await mkdir(join(legacyOut, 'legacy-task-1'), { recursive: true })
    await writeFile(join(legacyOut, 'legacy-task-1', 'plan.json'), JSON.stringify({ title: '旧任务', components: [] }), 'utf8')

    const svc = new BlueprintService(fakeCtx, { dataDir: join(tmp, 'data'), defaultImportSource: legacyOut })

    const created = await svc.createTask({ kind: 'plan', title: '测试产品', input: '帮研究生整理论文并记录偏好。', mock: true }, { interactiveMockDelay: 0 })
    const done = await svc.waitForTask(created.id)
    assert.equal(done.status, 'completed')
    assert.equal(done.trace.find((n) => n.id === 'extract').status, 'done')
    assert.equal(done.trace.find((n) => n.id === 'scanner').status, 'skipped')
    assert.equal(done.components.length, 17)
    assert.ok(done.files.includes('方案.md'))

    const refined = await svc.refineTask(done.id, { notes: '第一版只支持文本摘要。' }, { interactiveMockDelay: 0 })
    const refDone = await svc.waitForTask(refined.id)
    assert.equal(refDone.status, 'completed')
    assert.equal(refDone.revision, 2)
    assert.equal(refDone.parent_id, done.id)

    const parentReloaded = await svc.readTask(done.id, true)
    assert.equal(parentReloaded.revisions.length, 1)
    assert.equal(parentReloaded.groupVersions.length, 2)

    const compDoc = await svc.getComponentDoc('s03')
    assert.ok(compDoc.content.length > 50)
    assert.ok(compDoc.component.dshPackages.length > 0)

    // Path traversal protection
    await assert.rejects(() => svc.readTask('../etc', false), { status: 400 })
    await assert.rejects(() => svc.readArtifact(done.id, '../secret'), { status: 404 })

    // Import self-contained legacy out/
    const imp = await svc.importFromDirectory(legacyOut)
    assert.equal(imp.imported, 1)
    const impAgain = await svc.importFromDirectory(legacyOut)
    assert.equal(impAgain.imported, 0)
    assert.equal(impAgain.skipped, 1)

    await svc.dispose()
  })
})

test('Host plugin apply() registers webServer, tools, and skills and enforces auth', async () => {
  await withTmpDir(async (tmp) => {
    const registeredTools = new Map()
    const registeredSkills = []
    let registeredRoute = null
    const effects = []

    const makeCtx = () => {
      const ctx = {
        get(k) {
          if (k === 'llm') return { listProviders: () => [], listModels: async () => [] }
          if (k === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
          if (k === 'connection') return { requestRejection: ({ headers }) => (headers.authorization === 'ok' ? 0 : 403) }
          return undefined
        },
        effect(fn) { effects.push(fn()) },
        inject(deps, cb) {
          const scope = {
            effect: (fn) => effects.push(fn()),
            tools: { register: (def) => { registeredTools.set(def.name, def); return () => registeredTools.delete(def.name) } },
            skills: { register: (s) => { registeredSkills.push(s); return () => {} } },
            webServer: { register: (r) => { registeredRoute = r; return () => { registeredRoute = null } } },
          }
          cb(scope)
        },
      }
      return ctx
    }

    assert.equal(pluginName, 'dsh-harness-blueprint')
    apply(makeCtx(), { dataDir: tmp })
    assert.ok(registeredTools.has('blueprint_plan'))
    assert.ok(registeredTools.has('blueprint_audit'))
    assert.ok(registeredTools.has('blueprint_manage'))
    assert.equal(registeredSkills.length, 2)
    assert.equal(registeredRoute.auth, 'required')
    assert.equal(registeredRoute.path, '/harness-blueprint')

    const callHttp = async (method, url, { headers = {}, body } = {}) => {
      const req = Readable.from(body ? [JSON.stringify(body)] : [])
      req.method = method
      req.url = url
      req.headers = headers
      let status = 0
      const chunks = []
      const res = new EventEmitter()
      res.headersSent = false
      res.writableEnded = false
      res.writeHead = (s) => { status = s; res.headersSent = true }
      res.end = (chunk) => { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); res.writableEnded = true }
      await registeredRoute.handler(req, res, { principal: { kind: 'owner' } })
      const raw = Buffer.concat(chunks).toString('utf8')
      return { status, raw, body: raw && raw.startsWith('{') || raw.startsWith('[') ? JSON.parse(raw) : null }
    }

    const unauth = await callHttp('GET', '/harness-blueprint/api/bootstrap')
    assert.equal(unauth.status, 403)

    const boot = await callHttp('GET', '/harness-blueprint/api/bootstrap', { headers: { authorization: 'ok' } })
    assert.equal(boot.status, 200)
    assert.equal(boot.body.components.length, 17)
    assert.equal(boot.body.activeRoute.model, 'deepseek-flash')

    // Execute blueprint_plan tool directly (shared host service)
    const toolRes = await registeredTools.get('blueprint_plan').execute({ input: '做一个定时周报助手', mock: true })
    assert.equal(toolRes.status, 'completed')
    const rendered = registeredTools.get('blueprint_plan').output.render({}, toolRes)
    assert.ok(rendered[0].text.includes('completed'))

    // Confirm HTTP list sees the exact same task
    const list = await callHttp('GET', '/harness-blueprint/api/tasks', { headers: { authorization: 'ok' } })
    assert.equal(list.body.length, 1)
    assert.equal(list.body[0].id, toolRes.id)

    for (const cleanup of effects) {
      if (typeof cleanup === 'function') await cleanup()
    }
    assert.equal(registeredTools.size, 0)
    assert.equal(registeredRoute, null)
  })
})

test('runPlan activates conditional retry stages when review fails, and audit with PRD activates extract', async () => {
  await withTmpDir(async (tmp) => {
    const baseMock = new MockRunner()
    let reviewCount = 0
    const retryRunner = {
      name: 'mock-retry',
      model: 'mock-retry',
      async complete(stage, system, prompt, schema) {
        if (stage === 'review' && reviewCount === 0) {
          reviewCount += 1
          return {
            data: { ok: false, score: 55, issues: [{ section: '工具清单', problem: '缺少工具', severity: 'high' }], summary: '需修订' },
            usage: { input_tokens: 10, output_tokens: 10 },
          }
        }
        return baseMock.complete(stage, system, prompt, schema)
      },
    }
    const events = []
    const { plan } = await runPlan('做一个多步骤知识库助手', retryRunner, join(tmp, 'retry-plan'), {
      onStageEvent: (ev) => events.push(`${ev.stage}:${ev.type}`),
    })
    assert.equal(plan.design_attempts, 2)
    assert.ok(events.includes('design_retry:activate'))
    assert.ok(events.includes('design_retry:done'))
    assert.ok(events.includes('review_retry:done'))

    // Resume should hit cache for all LLM stages
    const resumeEvents = []
    await runPlan('做一个多步骤知识库助手', retryRunner, join(tmp, 'retry-plan'), {
      resume: true,
      onStageEvent: (ev) => resumeEvents.push(`${ev.stage}:${ev.type}`),
    })
    assert.ok(resumeEvents.includes('extract:cached'))
    assert.ok(resumeEvents.includes('design:cached'))

    // Audit with PRD runs extract on a self-contained temp repo
    const miniRepo = join(tmp, 'mini-repo')
    await mkdir(miniRepo, { recursive: true })
    await writeFile(join(miniRepo, 'index.js'), 'export function main() { return "hi" }\n', 'utf8')
    const auditEvents = []
    await runAudit(miniRepo, new MockRunner(), join(tmp, 'audit-prd'), {
      prdText: '需要定时每天汇总邮件。',
      onStageEvent: (ev) => auditEvents.push(`${ev.stage}:${ev.type}`),
    })
    assert.ok(auditEvents.includes('scanner:done'))
    assert.ok(auditEvents.includes('infer:done'))
    assert.ok(auditEvents.includes('extract:done'))
    assert.ok(auditEvents.includes('audit_review:done'))
  })
})
