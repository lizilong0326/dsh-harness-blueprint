/**
 * Deterministic "Does this actually need an Agent?" suitability assessment.
 * Inspired by agent-workshop's agent-prd Step 1: helps PMs & Solutions teams
 * avoid over-engineering simple apps or deterministic scripts as full Agents.
 */

const SIMPLE_APP_SIGNALS = [
  /纯展示|静态页面|官网|落地页|表单收集|问卷|纯CRUD|增删改查|后台管理系统/i,
  /不需要\s*ai|固定公式|纯规则|不需要模型/i,
]

const AGENT_SIGNALS = [
  /工具|调用|检索|查询|搜索|分析|整理|生成|审核|核对|客服|助手|助理|agent|智能体|工作流|自动|监控|对比|拆解|总结/i,
]

const WORKFLOW_SIGNALS = [
  /固定顺序|固定流程|一步步按固定|流水线|批处理|定时汇总|每日汇总|每周汇总/i,
]

/**
 * Assesses whether an extracted blueprint genuinely benefits from an Agent,
 * a lightweight workflow / single LLM call, or a traditional non-Agent app.
 */
export function assessAgentSuitability(extract = {}, decisions = [], inputText = '') {
  const facts = extract?.facts || {}
  const features = extract?.features || {}
  const raw = [
    inputText,
    extract?.one_liner || '',
    facts.goal?.value || '',
    facts.core_loop?.value || '',
    facts.deliverable?.value || '',
  ].join('\n')

  const mvpOptional = (Array.isArray(decisions) ? decisions : [])
    .filter((d) => d.decision === '必选' && d.id !== 's01' && d.id !== 's02')
  const fixedFlow = features.fixed_orchestration?.value === 'yes'
  const hasToolsOrExternal = features.external_ecosystem?.value === 'yes'
    || features.large_knowledge?.value === 'yes'
    || features.destructive_ops?.value === 'yes'
    || features.multi_step?.value === 'yes'
    || features.auto_completion?.value === 'yes'
    || features.context_heavy?.value === 'yes'

  const reasons = []

  if (SIMPLE_APP_SIGNALS.some((re) => re.test(raw)) && !hasToolsOrExternal && mvpOptional.length === 0) {
    reasons.push('需求描述偏向固定表单或规则逻辑，没有明显的工具调用、动态判断或多步自主决策需求。')
    reasons.push('建议优先评估用常规页面 / 规则脚本实现；若后续再引入 AI 问答，可用单次模型调用，不必上整套 Agent Harness。')
    return {
      level: 'traditional',
      label: '可先不用 Agent（传统程序更稳更省）',
      badge: '建议先评估传统方案',
      summary: '这类场景用确定性规则或常规表单就能稳定解决，强行做成自主 Agent 反而增加成本与不确定性。',
      reasons,
      recommendedMode: '传统程序 / 规则引擎',
    }
  }

  if (fixedFlow && mvpOptional.length <= 2) {
    reasons.push('核心流程顺序相对固定，步骤间不需要 AI 自主决定下一步路线。')
    reasons.push('把编排写死在代码/工作流里，只在需要理解或生成的节点调模型，比开放式 Agent 循环更可控、更容易验收。')
    return {
      level: 'workflow',
      label: '适合固定工作流 + AI 节点',
      badge: '推荐固定编排',
      summary: '编排形态明确，建议用固定流水线控制步骤顺序，在关键理解/生成步骤接入模型。',
      reasons,
      recommendedMode: '固定工作流（s16）+ 少量工具',
    }
  }

  if (!hasToolsOrExternal && mvpOptional.length === 0 && !WORKFLOW_SIGNALS.some((re) => re.test(raw))) {
    reasons.push('当前描述暂未体现多步工具协作、外部系统操作或复杂状态流转。')
    reasons.push('如果第一版只是「输入一段材料 → 生成一份文本」，单次 Prompt + 简单界面就能验证价值；确认需要多步检索或操作后再升级为完整 Agent。')
    return {
      level: 'single_llm',
      label: '可从单次模型调用起步',
      badge: '轻量起步即可',
      summary: '先用最小闭环（单轮调用或最简 1–2 个工具）跑通核心体验，验证有价值后再逐步加权限、记忆和调度。',
      reasons,
      recommendedMode: '单次模型调用 / 极简工具循环（s01 + s02）',
    }
  }

  if (features.destructive_ops?.value === 'yes') {
    reasons.push('涉及写入、发送或敏感数据操作，需要明确的权限分级与人工确认护栏（s03）。')
  }
  if (features.multi_step?.value === 'yes' || features.auto_completion?.value === 'yes') {
    reasons.push('单次交付需要多步拆解、动态观察结果并决定后续动作，适合 Agent 循环。')
  }
  if (features.large_knowledge?.value === 'yes' || features.external_ecosystem?.value === 'yes') {
    reasons.push('需要按需查阅专业资料或调用外部系统工具，不能靠纯聊天硬答。')
  }
  if (reasons.length === 0 && AGENT_SIGNALS.some((re) => re.test(raw))) {
    reasons.push('需要 AI 理解非结构化输入、结合工具或资料做判断并产出结构化交付物。')
  }
  if (reasons.length === 0) {
    reasons.push(`已识别出 ${mvpOptional.length} 项非基础 Harness 机制，适合以最小集 Agent 架构落地。`)
  }

  return {
    level: 'agent',
    label: '适合构建 Agent 产品',
    badge: '适合做 Agent',
    summary: `需要 AI 自主理解输入、调用工具并受控交付结果；第一版建议聚焦 ${mvpOptional.length + 2} 项必选机制跑通闭环。`,
    reasons,
    recommendedMode: mvpOptional.length >= 3 ? '集成 Agent Harness（含 s15）' : '最小闭环 Agent（s01 + s02 + 必要护栏）',
  }
}

/**
 * Lightweight pre-derivation hint during conversational intake before full extraction.
 */
export function intakeSuitabilityHint(text = '') {
  const clean = String(text || '').trim()
  if (clean.length < 10) return null
  if (SIMPLE_APP_SIGNALS.some((re) => re.test(clean)) && !AGENT_SIGNALS.some((re) => re.test(clean))) {
    return {
      level: 'traditional',
      text: '提示：这个想法看起来偏固定规则或常规应用，不一定需要上 Agent；如果仍想按 AI 助手方向探索，我们可以继续聊。',
    }
  }
  if (WORKFLOW_SIGNALS.some((re) => re.test(clean))) {
    return {
      level: 'workflow',
      text: '提示：你的流程顺序比较清晰，后续方案很可能会建议用「固定工作流 + AI 节点」，比完全开放的 Agent 更稳定。',
    }
  }
  return null
}
