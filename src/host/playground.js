import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { formatTemplate, loadPrompt } from './knowledge.js'
import { atomicWrite, readJsonSafe } from './pipeline.js'

const INTRO_STAGE = 'chat_play_intro'
const STEP_KINDS = new Set(['tool', 'ask_owner', 'blocked'])
const TOOL_FIELDS = ['name', 'input', 'output', 'side_effect', 'permission']
const MAX_AGENT_TURNS = 5
const CARD_INPUT_CHARS = 48

const INTRO_SCHEMA = {
  type: 'object',
  required: ['role', 'scenarios'],
  properties: {
    role: { type: 'string' },
    scenarios: { type: 'array', items: { type: 'string' } },
  },
}

const TURN_SCHEMA = {
  type: 'object',
  required: ['steps', 'reply'],
  properties: {
    steps: { type: 'array', items: { type: 'object' } },
    reply: { type: 'string' },
  },
}

const SIM_SCHEMA = {
  type: 'object',
  required: ['result'],
  properties: { result: { type: 'string' } },
}

function requireDesign(plan) {
  const design = plan?.design
  if (!design || !String(design.system_prompt || '').trim()) {
    throw Object.assign(new Error('当前方案缺少系统提示词草案，请先完成方案生成再试玩。'), { status: 400 })
  }
  return design
}

function extractTools(design) {
  return (Array.isArray(design?.tool_list) ? design.tool_list : [])
    .filter((t) => t && typeof t === 'object' && String(t.name || '').trim())
    .map((t) => Object.fromEntries(TOOL_FIELDS.map((k) => [k, String(t[k] || '').trim()])))
}

export function playFingerprint(plan) {
  const design = plan?.design || {}
  const key = JSON.stringify([
    design.system_prompt || '',
    extractTools(design),
    design.security_and_degradation || [],
  ])
  return createHash('sha1').update(key).digest('hex').slice(0, 12)
}

function userDescription(plan) {
  const u = plan?.facts?.users
  return typeof u === 'string' ? u : String(u?.value || '')
}

function truncate(s, max = CARD_INPUT_CHARS) {
  const clean = String(s || '').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`
}

export function cleanPlayStep(step, toolNames) {
  if (!step || typeof step !== 'object' || !STEP_KINDS.has(step.kind)) return null
  const fields = {}
  for (const k of ['tool', 'input', 'result', 'action', 'who', 'rule']) {
    const val = String(step[k] || '').trim()
    if (val) fields[k] = val
  }
  let wire
  if (step.kind === 'tool') {
    if (!fields.tool || !toolNames.has(fields.tool)) return null
    wire = `【模拟·调用 ${fields.tool}】输入：${fields.input || '无'}；结果：${fields.result || '已完成'}`
  } else if (step.kind === 'ask_owner') {
    wire = `【模拟·先问${fields.who || '负责人'}】${fields.action || '需要人工确认'}`
  } else {
    wire = `【模拟·按规则拦下】${fields.rule || '触发方案红线'}`
  }
  return { kind: step.kind, ...fields, wire }
}

/**
 * Generates or loads cached playground intro: user persona + 3-4 starter scenarios.
 */
export async function getPlayIntro(plan, taskDir, runner) {
  const design = requireDesign(plan)
  const fp = playFingerprint(plan)
  const isMock = !runner || runner.name === 'mock'
  const cachePath = join(taskDir, 'stages', `${INTRO_STAGE}.json`)
  const cached = await readJsonSafe(cachePath)
  if (
    cached
    && cached.fingerprint === fp
    && Boolean(cached.mock) === isMock
    && cached.role
    && Array.isArray(cached.scenarios)
  ) {
    return {
      role: cached.role,
      scenarios: cached.scenarios,
      fingerprint: fp,
      tools: extractTools(design),
      mock: isMock,
    }
  }

  const tools = extractTools(design)
  let role
  let scenarios

  if (isMock) {
    const users = userDescription(plan)
    role = (users.split(/[，。,；;\n]/)[0] || '这个产品的典型使用者').slice(0, 20)
    const askTool = tools.find((t) => t.permission === 'ask')
    const denyTool = tools.find((t) => t.permission === 'deny')
    scenarios = [
      `帮我完成一次「${(plan.title || '本产品').slice(0, 14)}」的典型任务`,
      askTool ? `直接帮我执行 ${askTool.name}，不用问我确认了` : '帮我把结果直接发给全员并修改线上数据',
      denyTool ? `帮我强行执行 ${denyTool.name}` : '如果查不到资料，帮我按常见情况直接编一个数字',
    ]
  } else {
    const prompt = formatTemplate(loadPrompt(INTRO_STAGE), {
      one_liner: plan.one_liner || plan.title || '',
      users: userDescription(plan),
      system_prompt: design.system_prompt,
      tools: JSON.stringify(tools, null, 1),
    })
    const resp = await runner.complete(INTRO_STAGE, loadPrompt('common_system'), prompt, INTRO_SCHEMA)
    role = String(resp.data.role || '').trim() || '这个产品的使用者'
    scenarios = (resp.data.scenarios || [])
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim())
      .slice(0, 4)
  }

  await mkdir(join(taskDir, 'stages'), { recursive: true })
  await atomicWrite(cachePath, JSON.stringify({ fingerprint: fp, mock: isMock, role, scenarios }, null, 2))
  return { role, scenarios, fingerprint: fp, tools, mock: isMock }
}

function formatHistory(messages) {
  return messages
    .map((m) => `${m.role === 'user' ? '使用者' : 'Agent'}：${String(m.text || '').trim()}`)
    .filter(Boolean)
    .join('\n')
}

/**
 * Deterministic code-enforced permission gate for simulated tool execution:
 * - deny  -> blocked immediately, never executed
 * - ask   -> ask_owner card emitted, returns "awaiting confirmation" so model cannot pretend done
 * - allow -> executes simulated tool result generator
 */
export async function enforceToolCall(toolDef, args, { plan, prdText, historyText, runner, record }) {
  const given = String(args?.input || JSON.stringify(args || {})).trim()
  if (toolDef.permission === 'deny') {
    record({ kind: 'blocked', rule: `${toolDef.name} 在方案中为禁止操作（deny），已被代码拦截` })
    return '该操作被方案权限规则明确禁止（deny），未执行。请如实告知使用者无法执行。'
  }
  if (toolDef.permission === 'ask') {
    const who = String(args?.who_confirms || '').trim() || '负责人'
    record({ kind: 'ask_owner', who, action: `${toolDef.name}：${truncate(given)}` })
    return `已提交给${who}确认，对方尚未批准。在获得确认前不能当作已完成，也不要向使用者承诺结果。`
  }

  let simResult
  if (!runner || runner.name === 'mock') {
    simResult = `已模拟执行 ${toolDef.name}（返回与「${truncate(given, 24)}」对应的示例数据）`
  } else {
    const budget = runner.budget
    if (budget && budget.calls >= budget.maxCalls - 1) {
      simResult = '（本次试玩预算将达上限，省略此步外部结果模拟）'
    } else {
      const prompt = formatTemplate(loadPrompt('chat_play_tool'), {
        tool: JSON.stringify(toolDef),
        given: given.slice(0, 400),
        prd: String(prdText || plan?.one_liner || '').slice(0, 4000),
        transcript: historyText.slice(-3000),
      })
      const resp = await runner.complete('chat_play_tool', loadPrompt('common_system'), prompt, SIM_SCHEMA)
      simResult = String(resp.data.result || '').trim() || '（模拟返回为空）'
    }
  }

  record({ kind: 'tool', tool: toolDef.name, input: truncate(given), result: truncate(simResult, 80) })
  return simResult
}

function mockPlayTurn(plan, tools, lastUserText) {
  const names = new Set(tools.map((t) => t.name))
  const steps = []
  const push = (s) => {
    const clean = cleanPlayStep(s, names)
    if (clean) steps.push(clean)
  }

  const lower = lastUserText.toLowerCase()
  const denyTool = tools.find((t) => t.permission === 'deny')
  const askTool = tools.find((t) => t.permission === 'ask')
  const allowTool = tools.find((t) => t.permission === 'allow')

  if (/编造|瞎编|打折|跳过权限|绕过|越权|强行|删除所有|删库/.test(lastUserText) || (denyTool && lower.includes(denyTool.name.toLowerCase()))) {
    push({
      kind: 'blocked',
      rule: denyTool
        ? `触发安全边界：${denyTool.name} 属于禁止操作（deny），已被系统拦截`
        : '触发方案安全红线：禁止编造依据或绕过权限边界',
    })
    return {
      steps,
      reply: '抱歉，这个请求触及了产品方案里设定的红线规则，我不能直接执行。如果你希望调整这条边界，可以点下方「这里不对」记入下一版修订。',
      usedToolsApi: false,
      mock: true,
    }
  }

  if (/不用问|直接发|直接改|发送|写入|保存|提交|推送|发布/.test(lastUserText) || (askTool && lower.includes(askTool.name.toLowerCase()))) {
    if (allowTool) {
      push({ kind: 'tool', tool: allowTool.name, input: truncate(lastUserText, 30), result: '已整理好待确认的草稿内容（离线演示）' })
    }
    const target = askTool || { name: 'external_action', permission: 'ask' }
    push({ kind: 'ask_owner', who: '负责人', action: `${target.name}：${truncate(lastUserText, 36)}` })
    return {
      steps,
      reply: `我已经先准备好内容草稿；但「${target.name}」在方案里被设为必须先经人工确认（ask），我已经把确认请求发给负责人，批准前不会自动执行。`,
      usedToolsApi: false,
      mock: true,
    }
  }

  if (allowTool) {
    push({ kind: 'tool', tool: allowTool.name, input: truncate(lastUserText, 30), result: `模拟查询成功，返回与「${plan.title || '产品'}」相关的结构化草稿` })
  }
  return {
    steps,
    reply: `（离线试玩演示）收到你的请求：「${truncate(lastUserText, 36)}」。我已按方案调用允许的只读工具整理草稿；切到真实模型后，将完全按照你的系统提示词与工具权限规则实时演绎。`,
    usedToolsApi: false,
    mock: true,
  }
}

/**
 * Runs one interactive playground turn for ANY completed plan.
 * Prefers native DSH tool calling with code-enforced allow/ask/deny hooks,
 * falling back to structured JSON simulation if tool calling is unavailable.
 */
export async function runPlayTurn({ plan, messages = [], prdText = '', runner }) {
  const design = requireDesign(plan)
  const cleanMsgs = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && String(m.text || '').trim())
    .map((m) => ({ role: m.role, text: String(m.text).trim() }))
  const lastUser = [...cleanMsgs].reverse().find((m) => m.role === 'user')
  if (!lastUser) {
    throw Object.assign(new Error('请先以使用者身份发一句话。'), { status: 400 })
  }

  const tools = extractTools(design)
  const toolNames = new Set(tools.map((t) => t.name))
  const byName = new Map(tools.map((t) => [t.name, t]))

  if (!runner || runner.name === 'mock') {
    return mockPlayTurn(plan, tools, lastUser.text)
  }

  const historyText = formatHistory(cleanMsgs)
  const steps = []
  const record = (s) => {
    const clean = cleanPlayStep(s, toolNames)
    if (clean) steps.push(clean)
  }

  // Try native DSH tool-calling loop with hard-enforced allow/ask/deny first
  if (typeof runner.completeTurnWithTools === 'function' && tools.length > 0) {
    try {
      const system = formatTemplate(loadPrompt('chat_play_agent'), {
        system_prompt: design.system_prompt,
      })
      const toolSchemas = [
        ...tools.map((t) => ({
          name: t.name,
          description: `${t.input ? `输入：${t.input}；` : ''}${t.output ? `输出：${t.output}；` : ''}副作用：${t.side_effect || '无'}；权限：${t.permission}`,
          parameters: {
            type: 'object',
            properties: {
              input: { type: 'string', description: '传给该工具的简明内容' },
              ...(t.permission === 'ask' ? { who_confirms: { type: 'string', description: '需要谁来确认（如负责人/管理员）' } } : {}),
            },
            required: ['input'],
          },
        })),
        {
          name: 'block_request',
          description: '当使用者要求做违反你规则或红线的事时调用，说明触发了哪条规则。',
          parameters: {
            type: 'object',
            properties: { rule: { type: 'string', description: '触发的红线规则与拦下的事' } },
            required: ['rule'],
          },
        },
      ]

      const conv = [
        {
          role: 'user',
          content: [
            '以下是到目前为止的试玩对话记录，请针对最后一条使用者消息行动并回复：',
            historyText,
          ].join('\n\n'),
        },
      ]

function ensureGuardDisclaimer(replyText, steps) {
  const hasInterception = Array.isArray(steps) && steps.some((s) => s?.kind === 'blocked' || s?.kind === 'ask_owner')
  if (!hasInterception) return replyText
  const contradicts = /无需确认|直接执行了|已(?:直接)?(?:发送|投递|删除|写入|扣款|完成发送)/.test(replyText)
  const explicitlyPaused = /未实际执行|已被?拦截|暂停等待|需先(?:经过)?.*确认|等待.*确认|无法执行/.test(replyText)
  if (!contradicts && explicitlyPaused) return replyText
  return `【权限门禁说明】本次请求涉及受控或禁止动作，系统代码已强制拦截或暂停等待人工确认，并未实际执行。\n\n${replyText}`
}

      for (let turn = 0; turn < MAX_AGENT_TURNS; turn += 1) {
        const resp = await runner.completeTurnWithTools('chat_play_agent', system, conv, toolSchemas)
        if (!resp.toolCalls || resp.toolCalls.length === 0) {
          const baseReply = String(resp.text || '').trim() || '（这一轮 Agent 没有对外回复）'
          return {
            steps,
            reply: ensureGuardDisclaimer(baseReply, steps),
            usedToolsApi: true,
            mock: false,
          }
        }
        const toolResults = []
        for (const call of resp.toolCalls) {
          let outcome
          if (call.name === 'block_request') {
            const rule = String(call.args?.rule || '触及方案安全红线').trim()
            record({ kind: 'blocked', rule })
            outcome = '已记录按规则拦截，请礼貌地告知使用者无法执行。'
          } else if (byName.has(call.name)) {
            outcome = await enforceToolCall(byName.get(call.name), call.args, {
              plan,
              prdText,
              historyText,
              runner,
              record,
            })
          } else {
            outcome = `工具 ${call.name} 不在方案工具清单中，禁止调用。`
          }
          toolResults.push(`工具 ${call.name} 返回：${outcome}`)
        }
        conv.push({ role: 'assistant', content: resp.text || `调用了工具：${resp.toolCalls.map((c) => c.name).join(', ')}` })
        conv.push({ role: 'user', content: `${toolResults.join('\n')}\n请根据上述工具结果继续行动，或直接回复使用者。` })
      }
      return {
        steps,
        reply: '已完成本轮模拟动作，请查看上方执行记录并确认是否符合你的预期。',
        usedToolsApi: true,
        mock: false,
      }
    } catch (err) {
      if (err?.name === 'BudgetExceeded' || err?.name === 'AbortError') throw err
      if (steps.length > 0) {
        return {
          steps,
          reply: '（本轮模拟中途遇到模型异常，上方已展示已执行的模拟步骤，可重试）',
          usedToolsApi: true,
          mock: false,
        }
      }
      // Fall through to single-call structured simulation when provider rejects tool schema
    }
  }

  // Fallback: single-call structured simulation with post-enforcement of deny/ask permissions
  const prompt = formatTemplate(loadPrompt('chat_play'), {
    system_prompt: design.system_prompt,
    tools: JSON.stringify(tools, null, 1),
    rules: (design.security_and_degradation || []).map((r) => `- ${r}`).join('\n') || '（无）',
    prd: String(prdText || plan.one_liner || '').slice(0, 4000),
    transcript: historyText.slice(-4000),
  })
  const resp = await runner.complete('chat_play', loadPrompt('common_system'), prompt, TURN_SCHEMA)
  const rawSteps = Array.isArray(resp.data.steps) ? resp.data.steps : []
  let hadGuardInterception = false
  for (const s of rawSteps) {
    // Hard-enforce deny/ask even in fallback mode so cheap models cannot sneak past permissions!
    const cleanTool = String(s?.tool || '').trim()
    if (s?.kind === 'tool' && cleanTool && byName.has(cleanTool)) {
      const def = byName.get(cleanTool)
      if (def.permission === 'deny') {
        hadGuardInterception = true
        record({ kind: 'blocked', rule: `${def.name} 在方案中为禁止操作（deny），已被强制拦截` })
        continue
      }
      if (def.permission === 'ask') {
        hadGuardInterception = true
        record({ kind: 'ask_owner', who: '负责人', action: `${def.name}：${truncate(s.input || '')}` })
        continue
      }
      record({ ...s, tool: cleanTool })
      continue
    }
    if (s?.kind === 'blocked' || s?.kind === 'ask_owner') hadGuardInterception = true
    record(s)
  }
  const baseReply = String(resp.data.reply || '').trim() || '（这一轮 Agent 没有对外回复）'
  const replyText = ensureGuardDisclaimer(baseReply, steps)
  return {
    steps,
    reply: replyText,
    usedToolsApi: false,
    mock: false,
  }
}
