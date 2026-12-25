import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addSuggestion, answerLimit, decisionPayload, decisionQuestions, notesLimit,
  readReply, referenceAnswer, replyKey, saveReply,
} from '../src/client/decisions.js'
import { pendingQuestions } from '../src/host/service.js'
import { EIGHT_QUESTIONS } from '../src/host/knowledge.js'
import { selectComponents } from '../src/host/rules.js'

const taskFor = (result, kind = 'plan') => ({ id: 'case/one', kind, result, questions: pendingQuestions(result, kind) })
const fact = (value, status = '明确') => ({ value, status })
const task = taskFor({ unknowns: ['请补充：constraints', '请补充：users'], design: { open_questions: ['什么时候发送？'] } })
const [first, second] = task.questions
const blank = { notes: '', answers: {} }

test('优先展示影响使用者和授权的问题，保留全部原题、类别和 ID', () => {
  const ordered = decisionQuestions(task)
  assert.deepEqual(ordered.map(q => q.category), ['需求', '设计', '需求'])
  assert.equal(ordered[0].id, second.id)
  assert.equal(ordered[0].original, second.text)
  assert.match(ordered[0].text, /给谁用/)
  assert.equal(ordered.at(-1).priority, false)
  assert.equal(task.questions[0].id, first.id)
})

test('服务端所有待确认组件都有对应的具体回答、依据和易懂的问题', () => {
  const sample = taskFor({ components: selectComponents({}) })
  const questions = decisionQuestions(sample)
  const answers = new Set()
  assert.ok(questions.length >= 14)
  for (const q of questions) {
    assert.ok(q.original.startsWith('【' + q.component + ' '))
    assert.ok(!q.text.includes('【'))
    const ref = referenceAnswer(sample, q)
    assert.ok(ref.basis.includes(q.componentName))
    assert.doesNotMatch(ref.answer, /这项先保留为待确认/)
    answers.add(ref.answer)
  }
  assert.equal(answers.size, questions.length)
  assert.match(referenceAnswer(sample, questions.find(q => q.component === 's03')).answer, /确认/)
})

test('服务端需求提取的八类原题分别给出针对性回答', () => {
  const sample = taskFor({ unknowns: EIGHT_QUESTIONS })
  const refs = decisionQuestions(sample).map(q => referenceAnswer(sample, q).answer)
  const expected = [/达标/, /使用|试用/, /材料/, /工具/, /有权/, /确认/, /重试/, /比例/]
  assert.equal(refs.length, expected.length)
  refs.forEach((answer, i) => assert.match(answer, expected[i]))
})

test('明确事实决定建议的场景，标题和未确认的猜测不能充当依据', () => {
  for (const [goal, fragment] of [['论文阅读', /原文页码/], ['经销商客服', /人工客服/], ['每周竞品简报', /简报/]]) {
    const sample = taskFor({ unknowns: ['请补充：deliverable'], facts: { goal: fact(goal), users: fact('虚构角色', '待确认') } })
    const ref = referenceAnswer(sample, decisionQuestions(sample)[0])
    assert.match(ref.answer, fragment)
    assert.ok(ref.basis.includes(goal))
    assert.doesNotMatch(ref.basis, /虚构角色/)
  }
  const other = taskFor({ unknowns: ['请补充：deliverable'], facts: { goal: fact('竞品简报', '待确认') } })
  other.title = '论文'
  const result = referenceAnswer(other, decisionQuestions(other)[0])
  assert.doesNotMatch(result.answer + result.basis, /竞品|论文/)
})

test('项目检查优先对照需求，对推断内容标明来源', () => {
  const sample = taskFor({ intent: { unknowns: ['请补充：deliverable'], facts: { goal: fact('客服') } },
    prd_extract: { facts: { goal: fact('论文阅读') } } }, 'audit')
  const q = decisionQuestions(sample)[0]
  assert.match(referenceAnswer(sample, q).basis, /对照需求.*论文阅读/)
  delete sample.result.prd_extract
  assert.match(referenceAnswer(sample, q).basis, /项目推断.*客服/)
})

test('复用上一版的明确回答要求题目和 ID 同时匹配，不自动写入', () => {
  const sample = { ...task, clarification: { answers: [{ ...second, answer: '给合作社负责人试用' }] } }
  const q = decisionQuestions(sample)[0]
  assert.equal(referenceAnswer(sample, q).answer, '给合作社负责人试用')
  assert.equal(decisionPayload(sample, blank).ready, false)
  sample.clarification.answers[0].text = '另一道题'
  assert.notEqual(referenceAnswer(sample, q).answer, '给合作社负责人试用')
})

test('常见领域问题有相应示例，不清楚的内容保留待确认', () => {
  const sample = taskFor({ unknowns: ['没有匹配的动态时怎么办？', '找不到答案要转人工吗？', '跨多篇论文对比吗？', '该怎么安排？'] })
  const refs = decisionQuestions(sample).map(q => referenceAnswer(sample, q).answer)
  assert.match(refs[0], /不发送空白/)
  assert.match(refs[1], /转人工/)
  assert.match(refs[2], /单篇/)
  assert.match(refs[3], /待确认/)
})

test('兼容已有回复草稿，按原任务隔离，忽略失效的题目和异常存储', () => {
  const map = new Map()
  const storage = { getItem: k => map.get(k), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) }
  const draft = { notes: '保留原答', answers: { [first.id]: '我自己写的' } }
  map.set('dsh.harness-blueprint.reply.case/one', JSON.stringify({ ...draft, answers: { ...draft.answers, stale: '旧题' } }))
  assert.deepEqual(readReply(task, storage), draft)
  assert.deepEqual(readReply({ ...task, id: 'new-version' }, storage), blank)
  assert.equal(saveReply(task, draft, storage), true)
  assert.deepEqual(JSON.parse(map.get(replyKey(task))), draft)
  saveReply(task, blank, storage)
  assert.equal(map.size, 0)
  assert.deepEqual(readReply(task, { getItem() { throw Error() } }), blank)
  assert.equal(saveReply(task, draft, {}), false)
})

test('采用建议保留原文、不重复、不截断，超长时不追加', () => {
  const initial = '已有说明  '
  const next = addSuggestion(initial, '参考', answerLimit)
  assert.equal(next, initial + '\n参考')
  assert.equal(addSuggestion(next, '参考', answerLimit), next)
  assert.equal(addSuggestion(initial, '参考', initial.length + 2), initial)
  assert.equal(addSuggestion('', '参考', 2), '参考')
})

test('只提交有内容的当前问题，规则只在生成时附加一次，支持仅改规则', () => {
  const draft = { notes: ' 手写要求 ', answers: { [first.id]: ' 先试用 ', [second.id]: ' ', stale: '无关' } }
  const request = decisionPayload(task, draft, '规则一\n规则二')
  assert.deepEqual(request.body, { notes: '手写要求\n\n规则一\n规则二', answers: { [first.id]: '先试用' } })
  assert.equal(request.count, 1)
  assert.equal(request.ready, true)
  assert.equal(decisionPayload(task, draft).body.notes, '手写要求')
  assert.equal(draft.notes, ' 手写要求 ')
  assert.equal(decisionPayload(task, blank, '  ').ready, false)
  assert.equal(decisionPayload(task, blank, '规则').ready, true)
  assert.equal(decisionPayload(task, { notes: '', answers: { [first.id]: '一条回答' } }).ready, true)
  assert.equal(decisionPayload({ questions: [] }, { notes: '只写要求', answers: {} }).ready, true)
})

test('规则与手写补充合计受 30000 字限制，单答最多 8000 字', () => {
  const full = { notes: '字'.repeat(notesLimit), answers: { [first.id]: '答'.repeat(answerLimit) } }
  assert.equal(decisionPayload(task, full).ready, true)
  assert.match(decisionPayload(task, full, '再加一句').error, /30,000/)
  full.answers[first.id] += '字'
  assert.match(decisionPayload(task, full).error, /8,000/)
})

test('客服长题保留原文与提交编号，参考答案区分可以建议的选择和要测量的数据', () => {
  const original = '目标用户是哪些角色，是实时提问还是异步提交工单？预估日均提问量和高峰并发分别是多少？'
  const sample = taskFor({facts:{goal:fact('知识库客服')},unknowns:[original]})
  const [q] = decisionQuestions(sample)
  assert.equal(q.original,original)
  assert.ok(q.text.length < original.length)
  const {answer}=referenceAnswer(sample,q)
  assert.match(answer,/工单/)
  assert.match(answer,/试用记录/)
  assert.doesNotMatch(answer,/\d/)
  assert.equal(decisionPayload(sample,{notes:'',answers:{[q.id]:answer}}).body.answers[sample.questions[0].id],answer)
  sample.clarification={answers:[{id:q.id,text:original,answer:'保留电话入口。'}]}
  assert.equal(referenceAnswer(sample,q).answer,'保留电话入口。')
  const unrelated=taskFor({facts:{goal:fact('论文阅读')},unknowns:[original]})
  assert.equal(decisionQuestions(unrelated)[0].text, original)
})
test('技术栈和授权问题有不同建议，不能把配置猜成既有事实',()=>{
  const s=taskFor({facts:{goal:fact('经销商客服')},design:{open_questions:['s03 权限系统是否需要？哪些人可以对外输出？','模型来源与技术栈约束有哪些？']}})
  const refs=decisionQuestions(s).map(q=>referenceAnswer(s,q))
  assert.match(refs[0].answer,/确认后才发送/)
  assert.match(refs[1].answer,/供应商.*待确认/)
})


test('多主题长题以开头的主题为准，避免列表把不同问题缩成同一句',()=>{
  const s=taskFor({facts:{goal:fact('知识库客服')},design:{open_questions:[
    '交互形态：第一版是否需要登录、会不会多人共用账号？是否需要另接权限系统校验？',
    '现有权限系统允许哪些角色直接对外输出答复，哪些操作必须由负责人确认后才能执行？',
    '权限系统需要区分多少种角色？在没有经过复核的情况下是否允许代替用户提交工单？',
  ]}})
  const qs=decisionQuestions(s)
  assert.equal(new Set(qs.map(q=>q.text)).size,3)
  const login = qs.find(q=>q.original.startsWith('交互形态'))
  assert.equal(login.priority,true)
  assert.match(login.text,/登录/)
  assert.match(referenceAnswer(s,login).answer,/个人账号/)
})
