import test from 'node:test'
import assert from 'node:assert/strict'
import { createInitialTrace } from '../src/host/knowledge.js'
import { drawingStages, drawingState } from '../src/client/drawing.js'

function scenario(kind = 'plan', hasPrd = false) {
  const task = { kind, status: 'running', trace: createInitialTrace(kind, hasPrd) }
  const stage = id => task.trace.find(node => node.id === id)
  const read = () => drawingState(task)
  return { task, stage, read }
}

test('绘制由任务阶段驱动，最后一步跑完后仍要等任务交付才画对勾', () => {
  const { task, stage, read } = scenario()
  assert.equal(read().ink, 1)
  drawingStages.plan.forEach((id, i) => {
    stage(id).status = 'running'
    const state = read()
    assert.equal(state.done, i)
    assert.equal(state.ink, i + 1)
    assert.equal(state.current.id, id)
    assert.equal(state.groups.findIndex(group => group.focused), Math.floor(i / 2))
    stage(id).status = 'done'
  })
  assert.equal(read().ink, 6)
  task.status = 'completed'
  assert.equal(read().ink, 7)
  assert.ok(read().groups.every(group => group.finished && !group.focused))
})

test('缓存命中能直接补齐图形，追加修改和复核不会重复绘制前两部分', () => {
  const { stage, read } = scenario()
  for (const id of drawingStages.plan.slice(0, 5)) Object.assign(stage(id), { status: 'done', cached: true })
  assert.equal(read().ink, 5)
  for (const id of ['design_retry', 'review_retry']) Object.assign(stage(id), { included: true, status: 'planned' })
  for (const id of ['design_retry', 'review_retry']) {
    stage(id).status = 'running'
    assert.equal(read().ink, 5)
    assert.equal(read().count, 8)
    assert.ok(read().groups[2].focused)
    assert.ok(read().groups.slice(0, 2).every(g => g.finished))
    stage(id).status = 'done'
  }
  stage('render').status = 'running'
  assert.equal(read().ink, 6)
})

test('检查项目时可跳过 PRD，对照和复核仍按顺序进行', () => {
  for (const withPrd of [true, false]) {
    const { stage, read } = scenario('audit', withPrd)
    assert.equal(read().count, withPrd ? 6 : 5)
    for (const id of ['scanner', 'infer']) stage(id).status = 'done'
    if (withPrd) {
      stage('extract').status = 'running'
      assert.equal(read().ink, 3)
      stage('extract').status = 'done'
    }
    stage('rules').status = 'running'
    assert.equal(read().ink, 4)
    assert.ok(read().groups[1].focused)
    stage('rules').status = 'done'
    stage('audit_review').status = 'running'
    assert.equal(read().ink, 5)
    assert.ok(read().groups[1].finished)
    assert.ok(read().groups[2].focused)
  }
})

test('停止或失败时保留已到达的阶段，不显示成功标志', () => {
  for (const status of ['stopping', 'aborted', 'failed']) {
    const { stage, task, read } = scenario()
    for (const id of drawingStages.plan.slice(0, 3)) stage(id).status = 'done'
    stage('design').status = status === 'stopping' ? 'running' : status
    task.status = status
    assert.equal(read().ink, 4)
    assert.equal(read().done, 3)
    assert.equal(read().groups[1].finished, false)
  }
})
