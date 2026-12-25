import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { COMPONENT_BY_ID, FEATURE_BY_ID, formatTemplate, loadPrompt } from './knowledge.js'
import { atomicWrite, readJsonSafe } from './pipeline.js'

export const FEATURE_PLAIN = {
  destructive_ops: '这个产品会不会替用户做「做了就收不回来」的事？比如删数据、花钱、替用户发消息，或接触敏感隐私信息？',
  audit_needed: '需不需要把 AI 做过的关键动作都记录下来、以后能审计追踪？或者某些操作要先拦截审核？',
  multi_step: '一次任务是不是要分好几步慢慢完成，中途需要告诉用户做到哪一步？',
  context_heavy: '会不会一次处理大量材料（比如几十页文档、多路并行查找），需要拆给子任务分头处理？',
  large_knowledge: 'AI 需要掌握的专业资料多不多？比如成套规章制度、产品手册，需要用到哪部分再查哪部分？',
  long_sessions: '用户和 AI 会不会一聊就很久、记录很长，担心聊着聊着把前面的关键决定忘了？',
  cross_session_memory: '下次再用的时候，AI 需不需要记住这个用户上次的偏好、历史决策和背景？',
  persistent_goals: '有没有跨天或中途可能被打断的大任务，下次打开需要接着上次进度继续做？',
  slow_operations: '有没有耗时几分钟以上的慢步骤，希望放到后台跑，不让用户干等？',
  scheduled: '需不需要 AI 到点自动干活？比如每天早上 8 点或每周一自动生成并提醒？',
  parallel_isolated: '要不要多个 AI 并行分工协作、互不干扰，像一个小团队一起交付？',
  external_ecosystem: '需不需要接入公司已有系统、MCP 工具或第三方插件生态？',
  fixed_orchestration: '整个流程是不是每次都按固定步骤走，中间不需要 AI 自己临场决定走哪条路？',
  auto_completion: '需不需要 AI 自己检查「活干完没有、结果达不达标」，不达标就自动返工？',
}

export const PLAIN_STAGE = 'chat_plain_questions'
export const PLAIN_SCHEMA = {
  type: 'object',
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', 'plain', 'audience'],
        properties: {
          index: { type: 'integer' },
          plain: { type: 'string' },
          audience: { type: 'string', enum: ['user', 'dev'] },
          duplicate_of: { type: 'integer' },
          priority: { type: 'integer' },
        },
      },
    },
  },
}

const TECH_MARKERS = [
  '组件 s', '特征', 'schema', '字段', '标签', '选型', '接口', '工具名', 'json',
  'api', 'sdk', 'token', '向量', '索引', '部署', '架构', '数据库', '缓存', '重试', '并发', '延迟', 'qps', '日志格式', '埋点', 'mcp',
]

export function looksTechnical(question = '') {
  const low = String(question || '').toLowerCase()
  return TECH_MARKERS.some((m) => low.includes(m))
}

export function questionId(text) {
  return createHash('sha256').update(String(text || '').trim()).digest('hex').slice(0, 20)
}

export function collectModelQuestions(result, kind = 'plan') {
  if (!result || typeof result !== 'object') return []
  const list = []
  const seen = new Set()
  const push = (raw, category) => {
    if (typeof raw !== 'string') return
    const clean = raw.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    list.push({ id: questionId(clean), text: clean, category })
  }
  if (kind === 'plan') {
    for (const q of (Array.isArray(result.unknowns) ? result.unknowns : [])) push(q, '需求')
    for (const q of (Array.isArray(result.design?.open_questions) ? result.design.open_questions : [])) push(q, '设计')
  } else {
    for (const src of [result.intent || {}, result.prd_extract || {}]) {
      for (const q of (Array.isArray(src?.unknowns) ? src.unknowns : [])) push(q, '需求')
    }
  }
  return list
}

export function collectComponentQuestions(result) {
  const out = []
  const comps = Array.isArray(result?.components) ? result.components : []
  for (const comp of comps) {
    if (comp?.decision !== '待确认') continue
    const feat = FEATURE_BY_ID[comp.feature || '']
    const rawQuestion = feat?.question || comp.feature || ''
    const original = `【${comp.id} ${comp.name}】${rawQuestion}`
    const plain = FEATURE_PLAIN[comp.feature || ''] || rawQuestion || original
    out.push({
      id: questionId(original),
      text: original,
      plain: `${plain}`,
      category: '组件',
      audience: 'user',
      component: comp.id,
      componentName: comp.name,
      priority: comp.id === 's03' || comp.id === 's17' ? 1 : 2,
      merged: [],
    })
  }
  return out
}

export async function loadPlainRewrites(taskDir) {
  const stagesDir = join(taskDir, 'stages')
  const saved = await readJsonSafe(join(stagesDir, `${PLAIN_STAGE}.json`))
  const source = await readJsonSafe(join(stagesDir, `${PLAIN_STAGE}.source.json`))
  if (!Array.isArray(saved?.items) || !Array.isArray(source)) return {}
  const map = {}
  for (const item of saved.items) {
    const i = item?.index
    if (!Number.isInteger(i) || i < 0 || i >= source.length) continue
    const plain = String(item.plain || '').trim()
    if (!plain) continue
    const dup = item.duplicate_of
    map[source[i]] = {
      plain,
      audience: item.audience === 'dev' ? 'dev' : 'user',
      priority: [1, 2, 3].includes(item.priority) ? item.priority : 2,
      duplicateOf: Number.isInteger(dup) && dup >= 0 && dup < i ? source[dup] : null,
    }
  }
  return map
}

/**
 * Generates & caches LLM plain-language rewrites + business/dev split + duplicate merging.
 * Safe to fail silently (callers always fall back to heuristic splitting).
 */
export async function rewriteTaskQuestions(result, kind, runner, taskDir, { onLog = () => {} } = {}) {
  const questions = collectModelQuestions(result, kind).map((q) => q.text)
  const stagesDir = join(taskDir, 'stages')
  await mkdir(stagesDir, { recursive: true })
  const outPath = join(stagesDir, `${PLAIN_STAGE}.json`)
  const srcPath = join(stagesDir, `${PLAIN_STAGE}.source.json`)

  const existingSrc = await readJsonSafe(srcPath)
  const existingOut = await readJsonSafe(outPath)
  if (Array.isArray(existingSrc) && Array.isArray(existingOut?.items)
    && JSON.stringify(existingSrc) === JSON.stringify(questions)) {
    return loadPlainRewrites(taskDir)
  }

  if (questions.length === 0) {
    await atomicWrite(outPath, JSON.stringify({ items: [] }, null, 2))
    await atomicWrite(srcPath, JSON.stringify([], null, 2))
    return {}
  }

  let items
  if (!runner || runner.name === 'mock') {
    items = questions.map((q, i) => ({
      index: i,
      plain: q,
      audience: looksTechnical(q) ? 'dev' : 'user',
      priority: i < 3 ? 1 : 2,
    }))
  } else {
    onLog('  ▶ 整理大白话待确认清单与业务/技术分流')
    const numbered = questions.map((q, i) => `${i}. ${q}`).join('\n')
    const prompt = formatTemplate(loadPrompt(PLAIN_STAGE), { questions: numbered })
    const resp = await runner.complete(PLAIN_STAGE, loadPrompt('common_system'), prompt, PLAIN_SCHEMA)
    items = resp?.data?.items || []
  }

  await atomicWrite(outPath, JSON.stringify({ items }, null, 2))
  await atomicWrite(srcPath, JSON.stringify(questions, null, 2))
  return loadPlainRewrites(taskDir)
}

/**
 * Produces enriched question list preserving stable `id` and `text` for existing UI/refine contracts,
 * while attaching `plain`, `audience` ('user' | 'dev'), `priorityRank` (1|2|3), and `merged` originals.
 */
export function buildEnrichedQuestions(result, kind = 'plan', rewrites = {}) {
  const modelQs = collectModelQuestions(result, kind)
  const present = new Set(modelQs.map((q) => q.text))
  const byOriginal = new Map()
  const users = []
  const devs = []

  for (const q of modelQs) {
    const rw = rewrites[q.text]
    const dupTarget = rw?.duplicateOf
    if (dupTarget && present.has(dupTarget) && byOriginal.has(dupTarget)) {
      byOriginal.get(dupTarget).merged.push(q.text)
      continue
    }
    const audience = rw?.audience || (looksTechnical(q.text) ? 'dev' : 'user')
    const priorityRank = rw?.priority || (q.category === '需求' ? 1 : 2)
    const entry = {
      id: q.id,
      text: q.text,
      plain: rw?.plain || q.text,
      category: q.category,
      audience,
      priorityRank,
      merged: [],
    }
    byOriginal.set(q.text, entry)
    if (audience === 'dev') devs.push(entry)
    else users.push(entry)
  }

  const compQs = collectComponentQuestions(result).map((c) => ({
    id: c.id,
    text: c.text,
    plain: c.plain,
    category: c.category,
    audience: 'user',
    priorityRank: c.priority,
    component: c.component,
    componentName: c.componentName,
    merged: [],
  }))

  const allUsers = [...users, ...compQs].sort((a, b) => a.priorityRank - b.priorityRank)
  return {
    users: allUsers,
    devs,
    all: [...allUsers, ...devs],
  }
}

/**
 * "帮我想想" — generates 2–3 concrete answer directions with trade-offs for a pending question.
 */
export async function suggestQuestionAnswer({ prdText = '', questionText = '', runner }) {
  const cleanQ = String(questionText || '').trim()
  if (!cleanQ) throw Object.assign(new Error('请提供要探讨的问题。'), { status: 400 })

  const parseOptions = (rawText) => {
    const options = []
    for (const line of String(rawText || '').split(/\r?\n/)) {
      const m = /^\s*([A-D])[.、:：)\]]\s*(.+?)\s*(?:——|--|—)\s*(.+)$/.exec(line.trim())
      if (m) {
        options.push({ key: m[1], answer: m[2].trim(), tradeoff: m[3].trim() })
      }
    }
    return options
  }

  if (!runner || runner.name === 'mock') {
    const reply = [
      'A. 先按最小范围人工确认后执行 —— 上线最快、风险最低，但前期需要多点一次确认。',
      'B. 允许只读自动执行，涉及写入/发送/变更时先经人确认 —— 兼顾效率与安全边界，推荐多数产品起步。',
      'C. 第一版先不纳入这项能力，放到二期再扩展 —— 缩短首版交付周期，但体验会更克制。',
      '你可以直接点选一个方向，或者结合你的业务补充想法。',
    ].join('\n')
    return { reply, options: parseOptions(reply), mock: true }
  }

  const prompt = formatTemplate(loadPrompt('chat_answer_suggest'), {
    prd: String(prdText || '（暂无完整需求文档）').slice(0, 6000),
    question: cleanQ,
  })
  const resp = await runner.completeText('chat_answer_suggest', loadPrompt('chat_system'), prompt)
  const reply = String(resp.text || '').trim()
  return {
    reply,
    options: parseOptions(reply),
    usage: resp.usage,
    mock: false,
  }
}

export function componentLabel(componentId) {
  const comp = COMPONENT_BY_ID[componentId]
  return comp ? `${componentId} ${comp.name}` : componentId
}

export async function readTaskPrdContext(taskDir, plan) {
  for (const name of ['product-prd.md', 'input.md', 'audit-input-prd.md', 'prd.md']) {
    try {
      const text = await readFile(join(taskDir, name), 'utf8')
      if (text.trim()) return text.slice(0, 8000)
    } catch { /* try next */ }
  }
  return plan ? `${plan.title || ''}\n${plan.one_liner || ''}` : ''
}
