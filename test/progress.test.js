import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../src/host/index.js'
import { MockRunner } from '../src/host/mock.js'
import { BlueprintService } from '../src/host/service.js'

const fast = { interactiveMockDelay: 0 }
const plan = { input: '帮老师定时整理教学材料', mock: true }

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'blueprint-progress-'))
  const service = new BlueprintService({}, { dataDir })
  t.after(async () => {
    await service.dispose()
    await rm(dataDir, { recursive: true, force: true })
  })
  return service
}

test('生成期间单任务快照只含已完成阶段，列表和文件接口不开放中间内容', async (t) => {
  const service = await fixture(t)
  const snapshots = []
  service.subscribe((event) => { if (event.task) snapshots.push(event.task) })
  const { id } = await service.createTask(plan, { interactiveMockDelay: 35 })
  const final = await service.waitForTask(id)
  assert.equal(final.status, 'completed')
  const early = snapshots.find((task) => task.stageOutputs.extract && !task.stageOutputs.model)
  assert.equal(early.status, 'running')
  assert.equal(early.stageOutputs.extract.facts.goal.value, plan.input)
  assert.deepEqual(early.result, {})
  for (const task of snapshots) {
    for (const stage of Object.keys(task.stageOutputs)) {
      assert.equal(task.trace.find((node) => node.id === stage)?.status, 'done')
    }
  }
  const { model, rules, design, review } = final.stageOutputs
  assert.deepEqual(model, final.result.elements)
  assert.equal(rules.components.length, 17)
  assert.ok(rules.components.some((item) => item.decision === '必选'))
  assert.deepEqual(design.tool_list[0], { name: 'fetch_input', permission: 'allow' })
  assert.equal(review.ok, true)
  assert.equal(final.stageOutputs.review_retry, undefined)
  assert.equal((await service.listTasks())[0].stageOutputs, undefined)
  await assert.rejects(() => service.readArtifact(id, 'stages/extract.json'), { status: 404 })
  const reloaded = await service.readTask(id, true)
  assert.deepEqual(reloaded.stageOutputs, final.stageOutputs)
})

test('审计仅提供扫描数、项目推断和差距，不带源码、证据或路径，PRD 单列', async (t) => {
  const service = await fixture(t)
  const project = join(service.dataRoot, 'private-project')
  await mkdir(project)
  await writeFile(join(project, 'README.md'), '# 帮用户写周报\nAPI_KEY=hidden-credential')
  await writeFile(join(project, 'private-source.js'), 'const tools = [] // internal-source')
  for (const input of ['', '帮学生整理论文']) {
    const { id } = await service.createTask({ kind: 'audit', project, input, mock: true }, fast)
    const { stageOutputs, result } = await service.waitForTask(id)
    assert.deepEqual(stageOutputs.scanner, { file_count: 2 })
    assert.equal(stageOutputs.infer.title, '帮用户写周报')
    assert.equal(stageOutputs.extract?.title, input || undefined)
    assert.equal(stageOutputs.rules.completion, result.completion)
    assert.equal(stageOutputs.rules.gaps[0].status, result.gaps[0].verdict)
    assert.equal(stageOutputs.audit_review.ok, result.review.ok)
    assert.doesNotMatch(JSON.stringify(stageOutputs), /private-|internal-source|hidden-credential|README|evidence/)
  }
})

test('重写、复审保留首轮判断，评审未通过仍可能成功生成，原始思考和敏感值不进入预览', async (t) => {
  const service = await fixture(t)
  const complete = MockRunner.prototype.complete
  const calls = []
  t.mock.method(MockRunner.prototype, 'complete', async function(stage, ...args) {
    calls.push(stage)
    const reply = await complete.call(this, stage, ...args)
    reply.data.reasoning = 'private-reasoning'
    if (stage === 'extract') {
      reply.data.facts.goal.source = 'private-source'
      reply.data.unknowns = ['密钥为 private-key', 'Bearer private-auth', '<think>private-thought</think>']
    }
    if (stage === 'design_retry') reply.data.tool_list[0].name = 'improved'
    if (stage.startsWith('review')) {
      reply.data.ok = false
      reply.data.score = stage === 'review' ? 30 : 60
      reply.data.issues = [{ severity: 'high', problem: '参见 /Users/private-user/notes.md' }]
    }
    return reply
  })
  const { id } = await service.createTask(plan, fast)
  const { status, stageOutputs } = await service.waitForTask(id)
  assert.deepEqual(calls, ['extract', 'model', 'design', 'review', 'design_retry', 'review_retry'])
  assert.equal(status, 'completed')
  assert.equal(stageOutputs.design.tool_list[0].name, 'fetch_input')
  assert.equal(stageOutputs.design_retry.tool_list[0].name, 'improved')
  assert.equal(stageOutputs.review.score, 30)
  assert.equal(stageOutputs.review_retry.score, 60)
  assert.equal(stageOutputs.review_retry.ok, false)
  assert.doesNotMatch(JSON.stringify(stageOutputs), /private-|system_prompt|source|reasoning/)
  const file = join(service.runsDir, id, '.web-task.json')
  await writeFile(file, JSON.stringify({ kind: 'plan', status: 'completed' }))
  const legacy = await service.readTask(id, true)
  assert.equal(legacy.stageOutputs.review, undefined)
  assert.equal(legacy.stageOutputs.design, undefined)
  assert.deepEqual(legacy.stageOutputs.review_retry, stageOutputs.review_retry)
  assert.deepEqual(legacy.stageOutputs.design_retry, stageOutputs.design_retry)
})

test('失败保留已完成阶段，继续时只展示本轮校验通过的缓存，失效输出不可复用', async (t) => {
  const service = await fixture(t)
  const complete = MockRunner.prototype.complete
  const calls = []
  let failAt = 'review'
  t.mock.method(MockRunner.prototype, 'complete', async function(stage, ...args) {
    calls.push(stage)
    if (stage === failAt) throw new Error('离线模拟失败')
    return complete.call(this, stage, ...args)
  })
  const { id } = await service.createTask(plan, fast)
  const failed = await service.waitForTask(id)
  assert.equal(failed.status, 'failed')
  assert.ok(failed.stageOutputs.design)
  assert.equal(failed.stageOutputs.review, undefined)
  calls.length = 0
  await service.resumeTask(id, fast)
  const reused = await service.waitForTask(id)
  assert.deepEqual(calls, ['review'])
  assert.deepEqual(reused.stageOutputs, failed.stageOutputs)
  assert.equal(reused.trace.find((item) => item.id === 'design').cached, true)

  await writeFile(join(failed.path, 'input.md'), '需求已变')
  failAt = 'extract'
  await service.resumeTask(id, fast)
  const changed = await service.waitForTask(id)
  assert.deepEqual(changed.stageOutputs, {})
  assert.equal(changed.components, null)
  assert.equal(changed.trace.find((item) => item.id === 'design').status, 'planned')
  failAt = null
  await service.resumeTask(id, fast)
  const done = await service.waitForTask(id)
  assert.equal(done.stageOutputs.extract.title, '需求已变')
})

test('交付写入失败不遗留运行中状态，恢复时复用已完成的评审', async (t) => {
  const service = await fixture(t)
  const complete = MockRunner.prototype.complete
  t.mock.method(MockRunner.prototype, 'complete', async function(stage, ...args) {
    if (stage === 'review') {
      const [id] = service.active.keys()
      await mkdir(join(service.runsDir, id, '方案.md'))
    }
    return complete.call(this, stage, ...args)
  })
  const { id } = await service.createTask(plan, fast)
  const failed = await service.waitForTask(id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.trace.find((node) => node.id === 'render').status, 'error')
  assert.equal(failed.stageOutputs.review.ok, true)
  await rm(join(failed.path, '方案.md'), { recursive: true })
  await service.resumeTask(id, fast)
  const recovered = await service.waitForTask(id)
  assert.equal(recovered.status, 'completed')
  assert.equal(recovered.trace.find((node) => node.id === 'review').cached, true)
  assert.deepEqual(recovered.stageOutputs, failed.stageOutputs)
})

test('用户停止时保留已完成的需求与选型，不把半途停止的方案当作成果', async (t) => {
  const service = await fixture(t)
  const designing = Promise.withResolvers()
  const complete = MockRunner.prototype.complete
  t.mock.method(MockRunner.prototype, 'complete', function(stage, ...args) {
    if (stage === 'design') {
      designing.resolve()
      this.delayMs = 2000
    }
    return complete.call(this, stage, ...args)
  })
  const { id } = await service.createTask(plan, fast)
  await designing.promise
  await service.stopTask(id)
  const stopped = await service.waitForTask(id)
  assert.equal(stopped.status, 'stopped')
  assert.deepEqual(Object.keys(stopped.stageOutputs), ['extract', 'model', 'rules'])
  assert.equal(stopped.trace.find((node) => node.id === 'design').status, 'interrupted')
})

test('兼容旧任务，不信任导入的额外字段或未完成阶段数据', async (t) => {
  const service = await fixture(t)
  const { id } = await service.createTask(plan, fast)
  const done = await service.waitForTask(id)
  const file = join(done.path, '.web-task.json')
  const meta = JSON.parse(await readFile(file, 'utf8'))
  meta.stageOutputs.design.system_prompt = 'private-system'
  meta.stageOutputs.infer = { title: 'private-skipped' }
  meta.stageOutputs.review_retry = { ok: true, summary: 'private-conditional' }
  await writeFile(file, JSON.stringify(meta))
  assert.deepEqual((await service.readTask(id, true)).stageOutputs, done.stageOutputs)
  delete meta.stageOutputs
  await writeFile(file, JSON.stringify(meta))
  const legacy = await service.readTask(id, true)
  assert.deepEqual(legacy.stageOutputs, done.stageOutputs)
  assert.deepEqual(legacy.components, done.components)
  assert.deepEqual(legacy.result, done.result)
})

test('经授权的单任务 SSE 与详情一致，全局订阅不推送阶段预览', { timeout: 5000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'blueprint-events-'))
  const cleanup = []
  const effect = (fn) => { cleanup.push(fn()) }
  let handler
  apply({
    effect,
    inject(deps, init) {
      if (deps.includes('webServer')) {
        init({ effect, webServer: { register(route) { handler = route.handler } } })
      }
    },
  }, { dataDir })
  t.after(async () => {
    for (const dispose of cleanup) await dispose?.()
    await rm(dataDir, { recursive: true, force: true })
  })
  const complete = MockRunner.prototype.complete
  t.mock.method(MockRunner.prototype, 'complete', function(...args) {
    this.delayMs = 0
    return complete.apply(this, args)
  })
  async function request(url, { input, receive, kind = 'owner' } = {}) {
    const req = Readable.from(input ? [Buffer.from(JSON.stringify(input))] : [])
    req.url = '/api/' + url
    req.method = input ? 'POST' : 'GET'
    const response = {}
    await handler(req, {
      writeHead(status) { response.status = status },
      write(msg) {
        if (msg.startsWith('data: ')) receive(JSON.parse(msg.slice(6)))
      },
      end(msg) { if (msg) response.body = JSON.parse(msg) },
    }, { principal: { kind } })
    return response
  }
  const global = []
  const finished = Promise.withResolvers()
  await request('events', { receive: (event) => {
    if (event.task) global.push(event.task)
    if (event.task?.status === 'completed') finished.resolve()
  } })
  const { body: { id } } = await request('tasks', { input: plan })
  await finished.promise
  assert.ok(global.length)
  assert.ok(global.every((task) => !Object.hasOwn(task, 'stageOutputs')))
  assert.equal((await request('events?taskId=' + id, { kind: 'guest' })).status, 403)
  const frames = []
  await request('events?taskId=' + id, { receive: (event) => frames.push(event.task) })
  const { body } = await request('tasks/' + id)
  assert.ok(frames[0].stageOutputs.extract)
  assert.deepEqual(frames[0].stageOutputs, body.stageOutputs)
})
