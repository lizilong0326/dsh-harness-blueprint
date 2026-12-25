import assert from 'node:assert/strict'
import test from 'node:test'

import { formatDuration, outputCount, processData } from '../src/client/process.js'
import { createInitialTrace } from '../src/host/knowledge.js'

const stage = (id, status = 'done', fields = {}) => ({ id, status, included: true, ...fields })
const names = result => result.outputs.map(item => item.id)

test('新任务只计入本次要执行的步骤，跳过和未触发的重写单列', () => {
  const trace = createInitialTrace('plan')
  const data = processData({ status: 'running', trace, files: ['input.md'], stageOutputs: {} })
  assert.equal(data.done, 0)
  assert.equal(data.steps.length, 6)
  assert.ok(data.extra.some(node => node.id === 'review_retry'))
  assert.equal(data.outputs.length, 0)
  assert.equal(processData({ trace: createInitialTrace('audit', false) }).steps.length, 5)
  assert.equal(processData({ trace: createInitialTrace('audit', true) }).steps.length, 6)
  assert.equal(outputCount(), 0)
})

test('运行中仅展示有内容的已完成步骤，保留本轮缓存、待确认和当前进度', () => {
  const trace = [stage('extract', 'done', { cached: true }),
    stage('model', 'running', { detail: '已生成 123 字…' }), stage('rules', 'planned')]
  const info = processData({
    status: 'running', trace,
    stageOutputs: {
      extract: { facts: { users: { value: '研究生', status: '待确认' } } },
      model: { tools: ['未完成的草稿'] },
      rules: { components: [{ id: 's05', decision: '必选' }] },
    },
  })
  assert.equal(info.done, 1)
  assert.equal(info.current.id, 'model')
  assert.equal(info.current.detail, '已生成 123 字…')
  assert.deepEqual(names(info), ['extract'])
  assert.equal(info.stages[0].cached, true)
  assert.deepEqual(info.stages[0].rows, [['谁会用', '研究生（待确认）']])
  assert.equal(info.decisions.length, 0)
})

test('文件必须来自后端清单。输入材料、日志和阶段路径不计产出，扫描清单去重', () => {
  const task = {
    kind: 'audit', status: 'completed',
    trace: [stage('scanner'), stage('render')],
    stageOutputs: { scanner: { file_count: 0 } },
    files: ['../方案.md', '.web-log.txt', 'stages/select.json', 'prd.md', 'input.md', 'clarification.json',
      'inventory.json', '差距报告.md', 'audit.json', '本该有的PRD.md', '差距报告.md'],
  }
  const info = processData(task)
  assert.deepEqual(names(info), ['差距报告.md', '本该有的PRD.md', 'audit.json', 'inventory.json'])
  assert.equal(info.materials.length, 3)
  assert.deepEqual(info.files.at(-1).rows, [['扫描范围', '0 个文件']])
  assert.equal(outputCount(task), info.outputs.length)
  assert.equal(outputCount({ ...task, files: [] }), 1)
})

test('新旧审查意见可以分别查看，离线数据不声称真实评审通过', () => {
  const task = {
    status: 'completed',
    trace: [stage('review'), stage('design_retry'), stage('review_retry')],
    stageOutputs: {
      review: { ok: false, issues: [{ severity: 'high', problem: '缺少权限检查' }] },
      design_retry: { tool_list: [{ name: '写入草稿', permission: 'ask' }] },
      review_retry: { ok: true, score: 89 },
    },
  }
  const info = processData(task)
  assert.deepEqual(names(info), ['review', 'design_retry', 'review_retry'])
  assert.match(info.outputs[0].rows[1][1], /缺少权限检查/)
  assert.match(info.outputs[1].preview, /先确认/)
  assert.match(info.outputs[2].preview, /通过/)
  assert.deepEqual(processData({ ...task, mock: true }).outputs[2].rows, [['检查结果', '演示数据，未做真实评审']])
})

test('旧版终稿只归到最后一次设计和复查，后端返回空预览时禁止用未过滤的终稿覆盖', () => {
  const old = {
    status: 'completed',
    result: {
      design_attempts: 2, facts: { goal: '草拟简报' }, elements: { tools: ['搜索'] },
      design: { security_and_degradation: ['优先只读'] }, review: { ok: true },
    },
  }
  assert.deepEqual(names(processData(old)), ['extract', 'model', 'design_retry', 'review_retry'])
  for (const status of ['completed', 'running', 'failed', 'stopped']) {
    assert.equal(outputCount({ ...old, status, stageOutputs: {} }), 0)
  }
})

test('审计时把项目推断与用户提供的对照需求分开，保留组件依据与差距', () => {
  const rule = { id: 's03', name: '权限', decision: '必选', reason: '写入需确认' }
  const info = processData({
    kind: 'audit', status: 'completed',
    result: {
      intent: { one_liner: '盘点库存' }, prd_extract: { facts: { goal: '核对盘点结果' } },
      components: [rule], completion: 0, gaps: [{ id: 's03', priority: 'P0', verdict: '缺失' }],
      review: { summary: '需核实权限' },
    },
  })
  assert.deepEqual(names(info), ['infer', 'extract', 'rules', 'audit_review'])
  assert.match(info.outputs[1].preview, /核对盘点结果/)
  assert.match(info.outputs[2].rows.at(-1)[1], /缺失/)
  assert.deepEqual(info.decisions, [rule])
})

test('异常退出后不显示仍在运行，不改原始记录，缺少用时时不伪造时长', () => {
  const trace = [stage('model', 'running')]
  assert.equal(processData({ status: 'failed', trace }).current.status, 'error')
  assert.equal(processData({ status: 'stopped', trace }).current.status, 'interrupted')
  assert.equal(trace[0].status, 'running')
  assert.equal(formatDuration(null), '')
  assert.equal(formatDuration(-10), '')
  assert.equal(formatDuration(0), '0 毫秒')
  assert.equal(formatDuration(4200), '4.2 秒')
  assert.equal(formatDuration(62000), '1 分 2 秒')
})
