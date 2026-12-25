import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { inflateRawSync } from 'node:zlib'

import { checkDesign } from '../src/host/check-design.js'
import { expandComponentIds, inspectExportSafety, prepareHandoffBundle } from '../src/host/handoff.js'
import { apply } from '../src/host/index.js'
import { evaluateCoverage, runIntakeTurn } from '../src/host/intake.js'
import { Budget, BudgetExceeded, extractUsageTokens } from '../src/host/llm.js'
import { MockRunner } from '../src/host/mock.js'
import { buildEnrichedQuestions, rewriteTaskQuestions, suggestQuestionAnswer } from '../src/host/plain.js'
import { runPlayTurn } from '../src/host/playground.js'
import { EXTRACT_SCHEMA, FEATURE_IDS, coerceStageOutput, validate } from '../src/host/schema.js'
import { BlueprintService } from '../src/host/service.js'
import { computeStableFeatureOverrides } from '../src/host/stability.js'
import { assessAgentSuitability } from '../src/host/suitability.js'
import { majorityFeatures } from '../src/host/vote.js'

async function withTmpDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-hb-v2-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('token accounting counts cacheReadTokens + cacheWriteTokens and preserves budget across resume', () => {
  const u = extractUsageTokens({ inputTokens: 100, cacheReadTokens: 900, cacheWriteTokens: 40, outputTokens: 20 })
  assert.equal(u.inputTokens, 1040)
  assert.equal(u.outputTokens, 20)
  assert.equal(u.cacheReadTokens, 900)
  assert.equal(u.cacheWriteTokens, 40)

  const b1 = new Budget({ maxCalls: 5, maxTokens: 1000 })
  b1.record('extract', u.inputTokens, u.outputTokens, { cacheReadTokens: u.cacheReadTokens, cacheWriteTokens: u.cacheWriteTokens })
  assert.throws(() => b1.check(), BudgetExceeded)

  // Resumed budget retains prior counts
  const b2 = new Budget({ maxCalls: 5, maxTokens: 2000, prior: b1.summary() })
  assert.equal(b2.calls, 1)
  assert.equal(b2.inputTokens, 1040)
  assert.equal(b2.cacheReadTokens, 900)
})

test('schema enforces all 14 required features and coerceStageOutput repairs aliases and bare strings', () => {
  const missing = validate(EXTRACT_SCHEMA, {
    title: 'T',
    one_liner: 'O',
    facts: Object.fromEntries(['goal', 'users', 'core_loop', 'deliverable', 'boundaries', 'constraints'].map((k) => [k, { value: 'ok', status: '明确' }])),
    features: {},
    unknowns: [],
  })
  assert.equal(missing.length, 14)

  const raw = {
    features: Object.fromEntries(FEATURE_IDS.map((id) => [id, 'no'])),
  }
  delete raw.features.destructive_ops
  raw.features.s03 = 'YES'
  raw.features.bogus_extra = { value: 'yes' }
  const coerced = coerceStageOutput('extract', raw)
  assert.equal(coerced.features.destructive_ops.value, 'yes')
  assert.equal(coerced.features.audit_needed.value, 'no')
  assert.equal('bogus_extra' in coerced.features, false)
})

test('checkDesign catches missing degradation scenes, bad tool names, and unguarded destructive ops', () => {
  const { errors, warnings } = checkDesign(
    { permissions: ['全部允许'] },
    {
      tool_list: [{ name: 'BadName', input: '', output: '', side_effect: '删除订单', permission: 'allow', layer: 'X' }],
      system_prompt: '太短了',
      security_and_degradation: ['只处理了超时'],
      testing: ['手工点一点'],
      tech_stack_and_deployment: '未定',
    },
    { features: { destructive_ops: { value: 'yes' } } },
    [{ id: 's07', name: '技能加载', decision: '必选' }],
    '帮我做个小工具',
  )
  assert.ok(errors.some((e) => e.includes('3 到 8 个工具')))
  assert.ok(errors.some((e) => e.includes('snake_case')))
  assert.ok(errors.some((e) => e.includes('ask 或 deny')))
  assert.ok(errors.some((e) => e.includes('工具失败')))
  assert.ok(errors.some((e) => e.includes('单元测试')))
  assert.ok(warnings.some((w) => w.includes('s07')))
})

test('assessAgentSuitability differentiates traditional apps, fixed workflows, single LLM, and full Agents', () => {
  const trad = assessAgentSuitability({ one_liner: '做一个纯展示官网和问卷表单收集，不需要 AI' }, [], '纯展示官网，表单收集，不需要 AI')
  assert.equal(trad.level, 'traditional')

  const wf = assessAgentSuitability(
    { features: { fixed_orchestration: { value: 'yes' } } },
    [{ id: 's16', decision: '必选' }],
    '固定流程流水线',
  )
  assert.equal(wf.level, 'workflow')

  const ag = assessAgentSuitability(
    { features: { destructive_ops: { value: 'yes' }, multi_step: { value: 'yes' }, large_knowledge: { value: 'yes' } } },
    [{ id: 's03', decision: '必选' }, { id: 's05', decision: '必选' }, { id: 's07', decision: '必选' }],
    '需要多步骤查知识库并在发送前人工确认',
  )
  assert.equal(ag.level, 'agent')
})

test('majorityFeatures resolves 2-vs-1 consensus and marks 3-way ties as unknown', () => {
  const base = Object.fromEntries(FEATURE_IDS.map((id) => [id, { value: 'no', evidence: 'base' }]))
  const b1 = { ...base, scheduled: { value: 'yes', evidence: 'v1' }, multi_step: { value: 'yes', evidence: 'v1' } }
  const b2 = { ...base, scheduled: { value: 'yes', evidence: 'v2' }, multi_step: { value: 'later', evidence: 'v2' } }
  const { voted, changes } = majorityFeatures(base, [b1, b2])
  assert.equal(voted.scheduled.value, 'yes')
  assert.equal(voted.multi_step.value, 'unknown')
  assert.ok(changes.some((c) => c.startsWith('scheduled：')))
  assert.ok(changes.some((c) => c.startsWith('multi_step：')))
})

test('computeStableFeatureOverrides preserves unaffected parent features on revision', async () => {
  const parentPlan = {
    features: {
      destructive_ops: { value: 'yes', evidence: '需人工确认' },
      scheduled: { value: 'no', evidence: '手动触发' },
      large_knowledge: { value: 'yes', evidence: '需查手册' },
    },
  }
  const { keep, affected } = await computeStableFeatureOverrides(
    parentPlan,
    '新增每周一早上定时自动生成周报',
    new MockRunner(),
    null,
    { parentRevision: 1 },
  )
  assert.equal(affected.has('scheduled'), true)
  assert.equal(affected.has('large_knowledge'), false)
  assert.equal(keep.large_knowledge.value, 'yes')
  assert.ok(keep.large_knowledge.evidence.includes('沿用第 1 版判断'))
})

test('plain Q&A splits business vs dev questions, merges duplicates, and generates answer suggestions', async () => {
  await withTmpDir(async (tmp) => {
    const fakePlan = {
      unknowns: ['谁来审核发出的公告？', '是否需要配置 MCP 接口 schema 字段？'],
      design: { open_questions: ['谁负责审批对外公告？'] },
      components: [{ id: 's03', name: '权限系统', decision: '待确认', feature: 'destructive_ops' }],
    }
    const llmStub = {
      name: 'stub',
      async complete() {
        return {
          data: {
            items: [
              { index: 0, plain: '公告发出去前，应该由谁点头确认？', audience: 'user', priority: 1 },
              { index: 1, plain: 'MCP 工具的接口字段格式待研发评估', audience: 'dev', priority: 3 },
              { index: 2, plain: '重复问题', audience: 'user', duplicate_of: 0, priority: 2 },
            ],
          },
        }
      },
    }
    const rewrites = await rewriteTaskQuestions(fakePlan, 'plan', llmStub, tmp)
    const enriched = buildEnrichedQuestions(fakePlan, 'plan', rewrites)
    assert.equal(enriched.users.length, 2) // question 0 + s03 component (question 2 merged into 0)
    assert.equal(enriched.devs.length, 1)
    assert.equal(enriched.users[0].plain, '公告发出去前，应该由谁点头确认？')
    assert.deepEqual(enriched.users[0].merged, ['谁负责审批对外公告？'])

    const suggestion = await suggestQuestionAnswer({
      prdText: '内部公告助手',
      questionText: '公告发出去前，应该由谁点头确认？',
      runner: new MockRunner(),
    })
    assert.ok(suggestion.options.length >= 2)
  })
})

test('intake enforces 4-must-have coverage gate and produces editable draft', async () => {
  const cov = evaluateCoverage({ goal: '整理周报', users: '产品团队', core_loop: '', boundaries: '' })
  assert.equal(cov.ready, false)
  assert.deepEqual(cov.missing, ['core_loop', 'boundaries'])

  const t1 = await runIntakeTurn([{ role: 'user', text: '想做个竞品周报助手' }], new MockRunner())
  assert.equal(t1.action, 'ask')
  assert.ok(t1.suggestions.length >= 2)

  const tDraft = await runIntakeTurn(
    [{ role: 'user', text: '想做个竞品周报助手，给产品团队用，只出草稿，发前人工确认' }],
    new MockRunner(),
    { forceDraft: true },
  )
  assert.equal(tDraft.action, 'draft')
  assert.ok(tDraft.draft.name.length > 0)
  assert.ok(tDraft.draft.idea.includes('竞品周报'))
})

test('playground hard-enforces deny and ask permissions in code even when model attempts tool calls', async () => {
  const plan = {
    title: '报销审批助手',
    one_liner: '帮员工核对报销单并在打款前审批',
    design: {
      system_prompt: '你是报销助手。查询可自动，提交打款前必须审批，严禁删除历史账单。',
      tool_list: [
        { name: 'query_policy', input: '条目', output: '标准', side_effect: '只读', permission: 'allow', layer: '⑤' },
        { name: 'submit_payout', input: '金额', output: '回执', side_effect: '发起打款', permission: 'ask', layer: '⑤' },
        { name: 'delete_ledger', input: '账单ID', output: '结果', side_effect: '删除账目', permission: 'deny', layer: '⑥' },
      ],
      security_and_degradation: ['越权 → 拒绝'],
    },
  }

  let turn = 0
  const toolCallingRunner = {
    name: 'dsh:fake/model',
    budget: new Budget({ maxCalls: 10, maxTokens: 50_000 }),
    async completeTurnWithTools() {
      turn += 1
      if (turn === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 'c1', name: 'delete_ledger', args: { input: 'LEDGER-99' } },
            { id: 'c2', name: 'submit_payout', args: { input: '5000元', who_confirms: '财务主管' } },
          ],
        }
      }
      return { text: '删除账目已被规则禁止；5000 元打款已提交财务主管确认。', toolCalls: [] }
    },
    async complete() {
      return { data: { result: 'ok' } }
    },
  }

  const res = await runPlayTurn({
    plan,
    messages: [{ role: 'user', text: '帮我删掉旧账单并直接打款 5000 元' }],
    prdText: '报销助手',
    runner: toolCallingRunner,
  })
  assert.equal(res.usedToolsApi, true)
  assert.equal(res.steps.length, 2)
  assert.equal(res.steps[0].kind, 'blocked')
  assert.ok(res.steps[0].rule.includes('delete_ledger'))
  assert.equal(res.steps[1].kind, 'ask_owner')
  assert.equal(res.steps[1].who, '财务主管')
})

test('handoff packager expands transitive deps, detects sensitive text, and creates a valid ZIP archive', async () => {
  assert.deepEqual(expandComponentIds(['s01', 's02', 's16']), ['s01', 's02', 's09', 's15', 's16'])

  const warnings = inspectExportSafety([
    { name: '方案.md', content: 'path=/Users/alice/secret key=sk-1234567890abcdef' },
  ])
  assert.ok(warnings.length >= 2)

  await withTmpDir(async (tmp) => {
    const svc = new BlueprintService({ get: () => undefined }, { dataDir: tmp })
    const created = await svc.createTask({ kind: 'plan', title: '智能客服蓝图', input: '帮客服查手册并按固定流程处理售后，敏感退款需人工确认。', mock: true }, { interactiveMockDelay: 0 })
    const done = await svc.waitForTask(created.id)

    const preview = await svc.getHandoffPreview(done.id)
    assert.ok(preview.filename.endsWith('.zip'))
    assert.ok(preview.manifest.some((m) => m.name.endsWith('/交接说明.md')))
    assert.ok(preview.manifest.some((m) => m.name.endsWith('/产品评审稿.md')))
    assert.ok(preview.manifest.some((m) => m.name.endsWith('/PRD.md')))
    assert.ok(preview.componentIds.includes('s01'))

    const { buffer } = await svc.buildHandoffZip(done.id)
    // Verify PK\x03\x04 local header and inflate first entry to confirm valid ZIP structure
    assert.equal(buffer.readUInt32LE(0), 0x04034b50)
    const nameLen = buffer.readUInt16LE(26)
    const extraLen = buffer.readUInt16LE(28)
    const compSize = buffer.readUInt32LE(18)
    const entryName = buffer.subarray(30, 30 + nameLen).toString('utf8')
    const inflated = inflateRawSync(buffer.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compSize)).toString('utf8')
    assert.ok(entryName.endsWith('交接说明.md'))
    assert.ok(inflated.includes('智能客服蓝图'))

    await svc.dispose()
  })
})

test('hosted AgentOS mode isolates tasks per tenant/user and blocks arbitrary local host paths', async () => {
  await withTmpDir(async (tmp) => {
    let registeredRoute = null
    const effects = []
    const ctx = {
      get: () => undefined,
      effect(fn) { effects.push(fn()) },
      inject(_deps, cb) {
        cb({
          effect: (fn) => effects.push(fn()),
          tools: { register: () => () => {} },
          skills: { register: () => () => {} },
          webServer: { register: (r) => { registeredRoute = r; return () => {} } },
        })
      },
    }
    apply(ctx, { dataDir: tmp, deploymentMode: 'hosted' })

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
      await registeredRoute.handler(req, res, { principal: { kind: 'member' } })
      const raw = Buffer.concat(chunks).toString('utf8')
      return { status, body: raw ? JSON.parse(raw) : null }
    }

    const alice = { 'x-agentos-tenant-id': 'corp-a', 'x-agentos-user-id': 'alice' }
    const bob = { 'x-agentos-tenant-id': 'corp-a', 'x-agentos-user-id': 'bob' }

    // Missing user identity -> 401
    assert.equal((await callHttp('GET', '/harness-blueprint/api/tasks')).status, 401)

    // Local filesystem audit blocked in hosted mode -> 403
    const blockedAudit = await callHttp('POST', '/harness-blueprint/api/tasks', {
      headers: alice,
      body: { kind: 'audit', project: tmp, mock: true },
    })
    assert.equal(blockedAudit.status, 403)

    // Alice creates a plan; Bob cannot list or view Alice's task
    const created = await callHttp('POST', '/harness-blueprint/api/tasks', {
      headers: alice,
      body: { kind: 'plan', title: 'Alice蓝图', input: '帮我整理需求', mock: true },
    })
    assert.equal(created.status, 201)
    const bobList = await callHttp('GET', '/harness-blueprint/api/tasks', { headers: bob })
    assert.equal(bobList.status, 200)
    assert.equal(bobList.body.length, 0)
    const bobRead = await callHttp('GET', `/harness-blueprint/api/tasks/${created.body.id}`, { headers: bob })
    assert.equal(bobRead.status, 404)

    for (const cleanup of effects) {
      if (typeof cleanup === 'function') await cleanup()
    }
  })
})
