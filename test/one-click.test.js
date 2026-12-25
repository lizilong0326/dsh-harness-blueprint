import assert from 'node:assert/strict'
import test from 'node:test'
import { EXTRACT_SCHEMA, validate } from '../src/host/schema.js'

import { IDEAS_KEY, readIdeas, taskRequest, updateIdeas } from '../src/client/ideas.js'
import { groupBlueprints } from '../src/client/versions.js'
import { exampleSpecs } from '../src/host/example-specs.js'
import { MockRunner } from '../src/host/mock.js'

function memoryStorage() {
  const data = new Map()
  return {
    getItem(key) { return data.get(key) ?? null },
    setItem(key, value) { data.set(key, String(value)) },
  }
}

const idea = { title: '会议助手', input: '整理会议记录' }
const draft = {
  kind: 'audit', title: '项目草稿', input: '检查已有功能', project: '/demo/project',
  mock: true, maxCalls: '7', maxTokens: '93000',
}

test('一键生成只使用所选想法，沿用模式和预算，不携带草稿内容或项目路径', () => {
  assert.deepEqual(taskRequest(draft, idea), {
    kind: 'plan', ...idea, project: '', mock: true, max_calls: 7, max_tokens: 93000,
  })
  assert.equal(taskRequest(draft).project, draft.project)
  assert.equal(taskRequest({ ...draft, kind: 'plan' }).project, '')
})

test('只保存标题和内容，按去除首尾空白后的内容去重、置顶和移除', () => {
  const storage = memoryStorage()
  const other = { title: idea.title, input: '整理读书笔记' }
  assert.deepEqual(readIdeas(storage), [])
  updateIdeas({ ...draft, ...idea }, false, storage)
  assert.deepEqual(readIdeas(storage), [idea])
  updateIdeas(other, false, storage)
  const renamed = { title: '会议纪要', input: '  整理会议记录\n' }
  assert.deepEqual(updateIdeas(renamed, false, storage), [renamed, other])
  assert.deepEqual(readIdeas(storage), [renamed, other])
  updateIdeas(idea, true, storage)
  assert.deepEqual(readIdeas(storage), [other])
  assert.throws(() => updateIdeas({ ...idea, input: ' ' }, false, storage), /先写/)
  assert.deepEqual(readIdeas(storage), [other])
})

test('本地内容损坏或无法读取时拒绝覆盖，写入失败时保留原想法', () => {
  const storage = memoryStorage()
  for (const invalid of ['{', '{}', '[{"title":"残缺"}]']) {
    storage.setItem(IDEAS_KEY, invalid)
    assert.equal(readIdeas(storage), null)
    assert.throws(() => updateIdeas(idea, false, storage), /无法读取/)
    assert.equal(storage.getItem(IDEAS_KEY), invalid)
  }
  const blocked = { getItem() { throw new Error('blocked') } }
  assert.equal(readIdeas(blocked), null)
  assert.throws(() => updateIdeas(idea, true, blocked), /无法读取/)
  storage.setItem(IDEAS_KEY, JSON.stringify([idea]))
  storage.setItem = () => { throw new Error('quota') }
  assert.throws(() => updateIdeas(idea, true, storage), /无法保存/)
  assert.deepEqual(readIdeas(storage), [idea])
})

function task(id, created, fields = {}) {
  return { kind: 'plan', title: '同名蓝图', id, created, root_id: id, ...fields }
}

function groupIds(tasks) {
  return groupBlueprints(tasks).map(group => group.map(item => item.id))
}

test('同源分支按时间显示最新版本，独立的同名蓝图分组显示，不改变原列表', () => {
  const tasks = [
    task('third', 3, { parent_id: 'second', revision: 3 }),
    task('first', 1),
    task('other', 4),
    task('branch', 5, { parent_id: 'first', revision: 2 }),
    task('second', 2, { parent_id: 'first', revision: 2 }),
  ]
  const original = structuredClone(tasks)
  assert.deepEqual(groupIds(tasks), [['branch', 'third', 'second', 'first'], ['other']])
  assert.deepEqual(tasks, original)
})

test('父级缺失时只按真实关联归组，区分应用类型，时间相同时按版号排序', () => {
  assert.deepEqual(groupIds([
    task('a', 4, { parent_id: 'missing', revision: 2 }),
    task('b', 4, { parent_id: 'missing', revision: 3 }),
    task('c', 3, { parent_id: 'missing', kind: 'audit' }),
    task('d', 2, { parent_id: 'gone', root_id: 'old' }),
    task('e', 1, { parent_id: 'lost', root_id: 'old' }),
    task('f', 5, { parent_id: 'absent' }),
  ]), [['f'], ['b', 'a'], ['c'], ['d', 'e']])
})

async function extract(input) {
  return (await new MockRunner().complete('extract', '', '<input>\n' + input + '\n</input>')).data
}

test('三条内置示例的演示结果与卡片承诺的产出一致', async () => {
  assert.equal(exampleSpecs.length, 3)
  for (const example of exampleSpecs) {
    const result = await extract(example.input)
    assert.equal(result.facts.deliverable.value, example.output, example.title)
    assert.deepEqual(validate(EXTRACT_SCHEMA, result), [], example.title)
    assert.equal(result.facts.deliverable.source, '内置示例')
    const custom = await extract(example.input + ' 另做一份摘要。')
    assert.notEqual(custom.facts.deliverable.source, '内置示例')
  }
})

// 与 service.js 追加到原文的补充确认格式一致。
function round(revision, questions, answer, notes) {
  return '\n\n## 用户补充确认（第 ' + revision + ' 版）\n' + JSON.stringify({
    '待确认问题（仅供定位，不代表事实）': questions,
    '逐条回答': [{ ...questions[0], answer }],
    '用户统一回复与修改要求': notes,
  }, null, 2)
}

test('多轮补充保留原需求、各轮回答和统一说明，不把问题里的关键词当作用户要求', async () => {
  const input = '帮我整理知识库。' + round(2, [
    { id: 'a', question: '怎样安排插件运行频率？' },
    { id: 'b', question: '是否允许删除资料？' },
  ], '每周一次', '需要异步处理') + round(3, [
    { id: 'c', question: '要保留哪些审计信息？' },
    { id: 'd', question: '是否需要多人协作？' },
  ], '记住偏好', '支持断点续跑')
  const { features } = await extract(input)
  for (const key of ['large_knowledge', 'scheduled', 'slow_operations', 'cross_session_memory', 'persistent_goals']) {
    assert.equal(features[key].value, 'yes', key)
  }
  for (const key of ['external_ecosystem', 'destructive_ops', 'audit_needed', 'parallel_isolated']) {
    assert.equal(features[key].value, 'unknown', key)
  }
})
