import assert from 'node:assert/strict'
import { File } from 'node:buffer'
import test from 'node:test'

import { importDocument, readDrafts, saveDrafts, validateStart } from '../src/client/drafts.js'

const legacyKey = 'dsh.harness-blueprint.draft.v1'
const draftKey = 'dsh.harness-blueprint.draft.v2'
const blank = { title: '', input: '' }
const empty = { kind: 'plan', plan: blank, audit: blank, project: '' }

function memoryStorage() {
  const data = new Map()
  return {
    getItem(key) { return data.get(key) ?? null },
    setItem(key, value) { data.set(key, String(value)) },
  }
}

for (const kind of ['plan', 'audit']) {
  test(`旧版 ${kind} 草稿只迁移到对应模式，并保留项目路径`, () => {
    const storage = memoryStorage()
    const doc = { title: '会议助手', input: '  整理会议纪要\n' }
    const project = '/demo/meeting'
    const original = JSON.stringify({ kind, ...doc, project })
    storage.setItem(legacyKey, original)
    const drafts = readDrafts(storage)
    assert.deepEqual(drafts, { ...empty, kind, [kind]: doc, project })
    assert.equal(saveDrafts(drafts, storage), true)
    assert.equal(storage.getItem(legacyKey), original)
    assert.deepEqual(JSON.parse(storage.getItem(draftKey)), drafts)
  })
}

test('保存后优先读取新版，切换模式时两个文档独立保留', () => {
  const storage = memoryStorage()
  const drafts = readDrafts(storage)
  assert.deepEqual(drafts, empty)
  drafts.plan.title = '会议助手'
  drafts.plan.input = '自动生成纪要'
  assert.deepEqual(drafts.audit, blank)
  drafts.kind = 'audit'
  drafts.audit = { title: '已有项目', input: '检查导出接口' }
  drafts.project = '/demo/meeting'
  assert.equal(saveDrafts(drafts, storage), true)
  storage.setItem(legacyKey, JSON.stringify({ kind: 'plan', input: '旧的想法' }))
  const restored = readDrafts(storage)
  assert.deepEqual(restored, drafts)
  restored.kind = 'plan'
  restored.plan.input = ''
  assert.equal(saveDrafts(restored, storage), true)
  assert.deepEqual(readDrafts(storage), restored)
  assert.deepEqual(restored.audit, drafts.audit)
})

test('受限存储、损坏 JSON 和非法字段均不会阻塞编辑', () => {
  const blocked = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('quota exceeded') },
  }
  assert.deepEqual(readDrafts(blocked), empty)
  assert.equal(saveDrafts(empty, blocked), false)
  const storage = memoryStorage()
  storage.setItem(draftKey, '{')
  assert.deepEqual(readDrafts(storage), empty)
  storage.setItem(draftKey, JSON.stringify({
    kind: 'unknown', project: false, plan: { title: 1, input: '可恢复' }, audit: null,
  }))
  assert.deepEqual(readDrafts(storage), { ...empty, plan: { title: '', input: '可恢复' } })
})

const plan = { kind: 'plan', input: '生成纪要', project: '', maxCalls: 10, maxTokens: 10000 }

test('生成蓝图要求输入想法，审计只要求项目路径，二者均限制正文长度', () => {
  assert.equal(validateStart(plan), '')
  assert.match(validateStart({ ...plan, input: ' \n' }), /想法/)
  const audit = { ...plan, kind: 'audit', project: '/demo/meeting', input: '' }
  assert.equal(validateStart(audit), '')
  assert.match(validateStart({ ...audit, input: '有需求', project: '  ' }), /项目/)
  for (const task of [plan, audit]) {
    assert.equal(validateStart({ ...task, input: '文'.repeat(150000) }), '')
    assert.match(validateStart({ ...task, input: '文'.repeat(150001) }), /15 万/)
  }
})

test('预算接受边界值和表单数字字符串，拒绝越界、非整数及无效值', () => {
  assert.equal(validateStart({ ...plan, maxCalls: '1', maxTokens: '1000' }), '')
  assert.equal(validateStart({ ...plan, maxCalls: 100, maxTokens: 2000000 }), '')
  for (const maxCalls of [0, 101, '1.5', '', 'abc']) {
    assert.match(validateStart({ ...plan, maxCalls }), /调用上限/)
  }
  for (const maxTokens of [999, 2000001, '1000.5', '', 'abc']) {
    assert.match(validateStart({ ...plan, maxTokens }), /Token/)
  }
})

test('导入 Markdown 和纯文本保留原文，仅去掉末尾扩展名并限制标题长度', async () => {
  const input = '  # 需求\r\n\r\n- 保留换行\n'
  for (const ext of ['md', 'MARKDOWN', 'Txt']) {
    const file = new File([input], `会议.v2.${ext}`)
    assert.deepEqual(await importDocument(file), { title: '会议.v2', input })
  }
  const long = '文'.repeat(150000)
  const file = new File([long], `${'标'.repeat(101)}.md`)
  assert.deepEqual(await importDocument(file), { title: '标'.repeat(100), input: long })
})

test('导入拒绝错误格式、空白和过长正文，大文件在读取前即被拦截', async () => {
  await assert.rejects(importDocument(new File(['正文'], '需求.md.pdf')), /Markdown/)
  await assert.rejects(importDocument(new File([' \t\n'], '空.txt')), /内容为空/)
  await assert.rejects(importDocument(new File(['文'.repeat(150001)], '长文.md')), /15 万/)
  await assert.rejects(importDocument({ name: '大文件.txt', size: 600001 }), /600 KB/)
})
