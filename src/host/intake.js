import { FACT_KEYS, formatTemplate, loadPrompt } from './knowledge.js'
import { intakeSuitabilityHint } from './suitability.js'

export const MAX_INTAKE_ROUNDS = 6
export const MUST_HAVE_FACTS = ['goal', 'users', 'core_loop', 'boundaries']
export const FINISH_INTAKE = '信息够了，帮我整理'
export const SKIP_INTAKE = '不确定，先跳过'

const UNSURE_WORDS = ['不确定', '不知道', '没想好', '还没想', '跳过', '待定', '说不清', '暂定']

const FACT_LABELS = Object.fromEntries(
  Object.entries(FACT_KEYS).map(([k, v]) => [k, v.split('：')[0]]),
)

const INTAKE_ROUNDS = [
  '给谁用、解决什么问题、怎样算做成（有没有可以衡量的标准）。',
  '用户从输入到拿到结果，中间会经过哪些步骤；需要接哪些外部系统、数据或资料。',
  '什么事绝对不能做（隐私、费用、安全上的红线）；出错了怎么办；有没有需要的专业知识。',
]

const MOCK_QUESTIONS = [
  {
    question: '明白了。先说说这个产品**给谁用**？主要帮他们解决什么麻烦？怎样算第一版做成了？\n\n比如：「给公司产品和解决方案同事用，输入想法就能产出架构蓝图，省掉反复对齐架构的时间」。说不清可以直接点跳过。',
    suggestions: ['先给内部团队试用', '面向外部客户自助使用', '不确定，先跳过'],
  },
  {
    question: '好的。用户从开始用到拿到结果，中间大概经过哪几步？需要读取或调用哪些外部系统/资料？\n\n比如：「输入需求 → 查知识库 → 生成草稿 → 人确认后再导出或发送」。',
    suggestions: ['纯文本输入，生成可编辑草稿', '需要查内部知识库或文档', '需要调用外部业务系统 API'],
  },
  {
    question: '最后一个关键问题：有什么事是**绝对不能做**的（红线/权限/隐私）？出错了希望怎么兜底？\n\n比如：「只生成草稿，发送或改数据前必须人工确认；没找到依据不能瞎编」。',
    suggestions: ['只出草稿，发/改前必经人工确认', '查不到依据直接说明，不编造', '涉及隐私数据不留存'],
  },
]

const COVERAGE_SCHEMA = {
  type: 'object',
  required: ['facts'],
  properties: {
    facts: {
      type: 'object',
      required: Object.keys(FACT_KEYS),
      properties: Object.fromEntries(Object.keys(FACT_KEYS).map((k) => [k, { type: 'string' }])),
    },
  },
}

const SUMMARIZE_SCHEMA = {
  type: 'object',
  required: ['name', 'idea'],
  properties: {
    name: { type: 'string', minLength: 1 },
    idea: { type: 'string', minLength: 1 },
  },
}

const INTAKE_TURN_SCHEMA = {
  type: 'object',
  required: ['action', 'facts'],
  properties: {
    action: { type: 'string', enum: ['ask', 'draft'] },
    facts: COVERAGE_SCHEMA.properties.facts,
    question: { type: 'string' },
    suggestions: { type: 'array', items: { type: 'string' } },
    name: { type: 'string' },
    idea: { type: 'string' },
  },
}

export function normalizeMessages(raw) {
  if (!Array.isArray(raw)) throw Object.assign(new Error('对话格式无效。'), { status: 400 })
  return raw
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => ({ role: m.role, text: String(m.text || '').trim() }))
    .filter((m) => m.text.length > 0)
}

export function formatTranscript(messages, skip = []) {
  const skipSet = new Set(skip)
  return messages
    .filter((m) => !skipSet.has(m.text))
    .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.text}`)
    .join('\n')
}

const EMPTY_FACT_VALUES = new Set(['无', '无说明', '未提及', '未说明', '未知', '缺', '暂无', '空', 'none', 'n/a', 'null', '-'])

export function evaluateCoverage(facts = {}) {
  const status = {}
  for (const key of Object.keys(FACT_KEYS)) {
    const val = String(facts?.[key] || '').trim()
    const lower = val.toLowerCase()
    const isExplicitUnsure = val.length > 0 && (
      /^(?:用户)?(?:不确定|不知道|没想好|还没想|跳过|待定|说不清|暂定)[，。,.!！；;\s]*$/.test(val)
      || (val.length <= 14 && UNSURE_WORDS.some((w) => val.includes(w)) && !/时|就|则|转人工|停止|提醒|确认/.test(val))
    )
    if (isExplicitUnsure) status[key] = '用户不确定'
    else if (val.length >= 2 && !EMPTY_FACT_VALUES.has(lower)) status[key] = '已说明'
    else status[key] = '缺'
  }
  const missing = MUST_HAVE_FACTS.filter((k) => status[k] === '缺')
  return {
    status,
    labels: FACT_LABELS,
    mustHave: MUST_HAVE_FACTS,
    missing,
    ready: missing.length === 0,
  }
}

function heuristicFactsFromMessages(messages) {
  const userText = messages.filter((m) => m.role === 'user' && m.text !== FINISH_INTAKE).map((m) => m.text).join('\n')
  const facts = { goal: '', users: '', core_loop: '', deliverable: '', boundaries: '', constraints: '' }
  const firstUser = messages.find((m) => m.role === 'user')?.text || ''
  if (firstUser.length >= 4) facts.goal = firstUser.slice(0, 80)
  if (/产品|解决方案|客户|团队|同事|员工|家长|学生|开发|运营|销售|用户|内部|个人/.test(userText)) {
    facts.users = '已提及目标使用者'
  }
  if (/输入|生成|整理|步骤|流程|查|输出|草稿|报告|→|->/.test(userText)) {
    facts.core_loop = '已提及基本使用流程'
    facts.deliverable = '已提及期望产出'
  }
  if (/不能|禁止|确认|红线|隐私|草稿|不编造|权限|审批|跳过|不确定/.test(userText)) {
    facts.boundaries = /跳过|不确定/.test(userText) && !/不能|禁止|确认|红线|隐私|草稿/.test(userText) ? '用户不确定' : '已提及操作边界'
  }
  return facts
}

/**
 * Runs one stateless conversational intake turn.
 * Code enforces the 4-must-have gate (goal, users, core_loop, boundaries) and max 6 rounds.
 */
export async function runIntakeTurn(rawMessages, runner, { forceDraft = false } = {}) {
  const messages = normalizeMessages(rawMessages)
  const userMessages = messages.filter((m) => m.role === 'user')
  if (userMessages.length === 0) {
    throw Object.assign(new Error('请先用一句话说说你的产品想法。'), { status: 400 })
  }

  const lastUser = userMessages[userMessages.length - 1].text
  const roundsAsked = messages.filter((m) => m.role === 'assistant').length
  const userWantsDraft = Boolean(forceDraft) || lastUser === FINISH_INTAKE
  const forced = userWantsDraft || roundsAsked >= MAX_INTAKE_ROUNDS
  const combinedUserText = userMessages.filter((m) => m.text !== FINISH_INTAKE).map((m) => m.text).join('\n')
  const suitabilityHint = intakeSuitabilityHint(combinedUserText)

  // Offline mock path
  if (!runner || runner.name === 'mock') {
    const facts = heuristicFactsFromMessages(messages)
    const cov = evaluateCoverage(facts)
    if (forced || roundsAsked >= MOCK_QUESTIONS.length || (roundsAsked >= 1 && cov.ready)) {
      const firstLine = userMessages[0].text.split(/[，。,.!！?？\n]/)[0].trim()
      const name = (firstLine.slice(0, 18) || '未命名产品蓝图')
      const cleaned = userMessages.filter((m) => m.text !== FINISH_INTAKE && m.text !== SKIP_INTAKE).map((m) => m.text)
      const idea = [
        `# ${name}`,
        '',
        '## 核心想法与补充',
        ...cleaned.map((t, idx) => `${idx + 1}. ${t}`),
        '',
        cov.missing.length ? `## 暂待确认\n- ${cov.missing.map((k) => FACT_LABELS[k]).join('、')}` : '',
      ].filter(Boolean).join('\n')
      return {
        action: 'draft',
        reply: '好，我把你的想法整理成了一份需求草稿。确认或微调后，就可以直接开始生成蓝图：',
        draft: { name, idea },
        coverage: cov,
        suitabilityHint,
        mock: true,
      }
    }
    const q = MOCK_QUESTIONS[Math.min(roundsAsked, MOCK_QUESTIONS.length - 1)]
    return {
      action: 'ask',
      reply: q.question,
      suggestions: [...q.suggestions.slice(0, 2), SKIP_INTAKE, FINISH_INTAKE],
      coverage: cov,
      suitabilityHint,
      mock: true,
    }
  }

  // Real DSH LLM path: structured single-turn assessment with deterministic must-have gate
  const transcriptText = formatTranscript(messages, [FINISH_INTAKE])
  const prompt = [
    '你在帮提出产品想法的人把一个 AI Agent 产品点子聊清楚，整理成一份需求草稿。',
    '',
    '## 到目前为止的对话',
    transcriptText,
    '',
    `当前已追问 ${roundsAsked} 轮（最多 ${MAX_INTAKE_ROUNDS} 轮）。`,
    `强制整理草稿：${forced ? '是（必须返回 action="draft"）' : '否（四项必须信息 goal/users/core_loop/boundaries 齐全时返回 draft，否则返回 ask）'}。`,
    '',
    '## 规则',
    '1. 先盘点六个维度 facts（goal、users、core_loop、deliverable、boundaries、constraints）：对话里提到的简明写一句，用户明确说不知道的写「用户不确定」，未提到的写空字符串。',
    '2. 绝对不要替用户编造未提到的细节。',
    '3. 若 action="ask"：一次只问最要紧的 1 个问题（用大白话，配 1 个具体例子，不提技术术语），并给 2–3 个简短快捷回答 suggestions（每条不超过 24 字）。',
    '4. 若 action="draft"：给一个简洁产品名 name（不超过 24 字）和结构清晰的 Markdown 需求草稿 idea（包含目标、用户、核心闭环、操作边界与暂未确定项）。',
    '',
    '只输出一个 JSON 对象：',
    '{"action":"ask|draft","facts":{"goal":"","users":"","core_loop":"","deliverable":"","boundaries":"","constraints":""},"question":"...","suggestions":["..."],"name":"...","idea":"..."}',
  ].join('\n')

  try {
    const resp = await runner.complete('chat_intake_turn', loadPrompt('chat_system'), prompt, INTAKE_TURN_SCHEMA)
    const data = resp.data
    const cov = evaluateCoverage(data.facts)

    // Deterministic gate: never draft early if must-have items are missing and not forced.
    if (forced || (data.action === 'draft' && cov.ready)) {
      let name = String(data.name || '').trim().slice(0, 40)
      let idea = String(data.idea || '').trim()
      if (!name || !idea) {
        const sumPrompt = formatTemplate(loadPrompt('chat_intake_summarize'), {
          transcript: formatTranscript(messages, [FINISH_INTAKE, SKIP_INTAKE]),
        })
        const sum = await runner.complete('chat_summarize', loadPrompt('common_system'), sumPrompt, SUMMARIZE_SCHEMA)
        name = String(sum.data.name || '').trim().slice(0, 40)
        idea = String(sum.data.idea || '').trim()
      }
      return {
        action: 'draft',
        reply: '好，我把你说的整理成了一份需求草稿。看看对不对，可以直接编辑，确认后就开始生成产品蓝图：',
        draft: { name, idea },
        coverage: cov,
        suitabilityHint,
        usage: resp.usage,
        mock: false,
      }
    }

    let question = String(data.question || '').trim()
    if (!question) {
      const focus = INTAKE_ROUNDS[Math.min(roundsAsked, INTAKE_ROUNDS.length - 1)]
      const askPrompt = formatTemplate(loadPrompt('chat_intake_ask'), { transcript: transcriptText, focus })
      const askResp = await runner.completeText('chat_intake_ask', loadPrompt('chat_system'), askPrompt)
      question = String(askResp.text || '').trim()
    }
    const quick = (Array.isArray(data.suggestions) ? data.suggestions : [])
      .map((s) => String(s || '').trim().slice(0, 30))
      .filter((s) => s && s !== SKIP_INTAKE && s !== FINISH_INTAKE)
      .slice(0, 3)

    return {
      action: 'ask',
      reply: question,
      suggestions: [...quick, SKIP_INTAKE, FINISH_INTAKE],
      coverage: cov,
      suitabilityHint,
      usage: resp.usage,
      mock: false,
    }
  } catch (err) {
    if (err?.name === 'BudgetExceeded' || err?.name === 'AbortError') throw err
    // Graceful fallback to fixed 3-round prompt flow
    if (forced || roundsAsked >= INTAKE_ROUNDS.length) {
      const sumPrompt = formatTemplate(loadPrompt('chat_intake_summarize'), {
        transcript: formatTranscript(messages, [FINISH_INTAKE, SKIP_INTAKE]),
      })
      const sum = await runner.complete('chat_summarize', loadPrompt('common_system'), sumPrompt, SUMMARIZE_SCHEMA)
      return {
        action: 'draft',
        reply: '好，我把你说的整理成了一份需求草稿。确认或修改后即可开始生成蓝图：',
        draft: { name: String(sum.data.name || '').trim().slice(0, 40), idea: String(sum.data.idea || '').trim() },
        coverage: evaluateCoverage(heuristicFactsFromMessages(messages)),
        suitabilityHint,
        mock: false,
      }
    }
    const focus = INTAKE_ROUNDS[Math.min(roundsAsked, INTAKE_ROUNDS.length - 1)]
    const askPrompt = formatTemplate(loadPrompt('chat_intake_ask'), { transcript: transcriptText, focus })
    const askResp = await runner.completeText('chat_intake_ask', loadPrompt('chat_system'), askPrompt)
    return {
      action: 'ask',
      reply: String(askResp.text || '').trim(),
      suggestions: [SKIP_INTAKE, FINISH_INTAKE],
      coverage: evaluateCoverage(heuristicFactsFromMessages(messages)),
      suitabilityHint,
      mock: false,
    }
  }
}
