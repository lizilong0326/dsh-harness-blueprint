import { answerGuide } from './answerGuides.js'

// Suggestions are local examples. Only explicit adoption puts them in the reply.
const FIELDS = {
  goal: ['目标', '最想先解决哪个问题？', '先让使用者拿一个真实例子试用，能少做一次重复整理就算第一步达标。'],
  users: ['使用者', '第一版先给谁用？', '先给直接处理这项任务的人试用，暂时不开放给其他人。'],
  core_loop: ['流程', '从提供材料到拿到结果，要经过哪几步？', '由我提供材料，助手整理一份草稿，列出缺失信息，等我补充后再定稿。'],
  deliverable: ['交付物', '最后希望拿到什么？', '先给我一份可编辑的草稿，列明结果、依据和还需核实的内容。'],
  boundaries: ['操作边界', '哪些事必须先问过你？', '只生成草稿。发送、删除或修改数据前，展示内容和影响范围，等我确认。'],
  constraints: ['使用限制', '有没有成本、时限或使用环境上的限制？', '先手动试一次，记录耗时和费用。超出我设定的预算就暂停，不自动加次数。'],
}

// The server creates these questions from the feature catalogue in host/knowledge.js.
// Keep IDs stable while explaining the trade-offs without requiring the component names.
const COMPONENTS = {
  s03: ['哪些操作需要你确认？', '只允许读取我选定的资料。发送、付款、删除或写入前，列出对象和内容，等我确认。', '这些操作会影响他人或更改数据。', 'boundaries'],
  s04: ['需要记录哪些操作？', '记录谁在何时确认了什么操作、结果是否成功。不要把密码和材料全文写进日志。', '出了问题需要追溯，但记录本身也可能泄露内容。', 'boundaries'],
  s05: ['要不要分步显示进度？', '按准备材料、处理、核对结果三步显示进度。失败时告诉我停在哪一步、能否重试。', '分步提示能区分等待、缺材料和执行失败。', 'core_loop'],
  s06: ['需要把大任务拆开处理吗？', '先按材料逐份处理，分别保留出处，再合并重复结论。第一版不并行处理。', '分开处理能减少不同材料之间的混淆。', 'core_loop'],
  s07: ['资料很多时，怎样挑出相关内容？', '只在我有权查看的资料中查找，优先使用与问题相关的最新有效版本，并保留出处。', '整库读取会带入过期资料和无关内容。', 'deliverable'],
  s08: ['对话或记录很长时，哪些内容不能丢？', '保留已确认的决定、引用和未完成事项，长篇记录只留摘要和原文入口。', '压缩长记录时，决定和原始出处需要能找回。', 'core_loop'],
  s09: ['新对话要沿用哪些偏好？', '默认只在这次对话中使用。只有我点了保存，才在下次沿用，并允许我查看和删除。', '自动沿用过去的偏好可能把旧要求带进新任务。', 'users'],
  s10: ['中断后要接着上次的进度做吗？', '保存最后一个成功步骤。恢复时先核对已经完成的操作，再从未完成的步骤继续。', '从头重试可能重复写入或发送。', 'core_loop'],
  s11: ['耗时的步骤要放到后台吗？', '先显示进度，允许我离开页面后再回来查看。长时间没有进展就提醒我，并提供取消入口。', '长时间等待时，需要知道任务是否仍在运行。', 'constraints'],
  s12: ['要自动运行吗？什么时候运行？', '先由我手动启动。需要定时运行时，先让我确认时间、时区和频率，只生成草稿。', '定时生成和自动发送是两项独立授权。', 'core_loop'],
  s13: ['多个任务需要同时进行吗？', '第一版依次执行，每个任务单独保存材料和结果，不把不同任务的内容混在一起。', '并行任务需要防止资料串用或互相覆盖。', 'users'],
  s14: ['需要接入哪些外部工具？', '先用我手动提供的资料。确实要接入时，只给指定工具读取所需内容的权限。', '接入外部工具可能扩大资料可见范围。', 'boundaries'],
  s16: ['每次都按固定步骤做吗？', '固定材料核对、生成草稿和结果确认这几步。缺少关键信息就停下来问我。', '固定步骤便于复核，异常情况仍需单独处理。', 'core_loop'],
  s17: ['怎样判断结果已经合格？', '自动检查必填项和引用是否齐全，缺失项单独列出。内容是否可用由我确认。', '格式检查无法替代对内容的判断。', 'deliverable'],
}

// Pattern, relevant fact, explanation, optional answer overriding the domain default.
const TOPICS = [
  [/要达成什么|产品目标|核心目标|要解决什么/, 'goal', '明确首个目标，才能判断第一版是否有用。'],
  [/给谁用|谁会用|哪些用户|用户群|目标用户|面向谁|使用者/, 'users', '先明确第一批使用者，才能确定他们能看到什么。'],
  [/完整交付|完整流程|闭环|用户路径|分几步/, 'core_loop', '试一次完整流程才能看出何时需要人确认。'],
  [/外部动作|调用.*系统|接入.*工具|接口|\bAPI\b/i, 'boundaries', COMPONENTS.s14[2], COMPONENTS.s14[1]],
  [/领域知识|知识(库来源|来源)|业务规则|文档结构/, 'deliverable', COMPONENTS.s07[2], COMPONENTS.s07[1]],
  [/失败怎么办|失败时|异常处理|超时|降级|幻觉|断点/, 'boundaries', '读取失败可以重试，但越权和缺少依据不能靠重复执行解决。', '缺少证据时标明未核实。超时就保留已完成的步骤，提示我重试。权限不足时停止，不绕过限制。'],
  [/算成功|成功标准|完成率|准确率|验收|达标|合格|完成标准/, 'deliverable', '先有实际样本和测量方法，才能给出可靠的目标值。', '先拿一组有标准答案的样例试跑，记录正确完成的比例、每次耗时和费用，核对错误原因后再定合格线。'],
  [/没有.*(匹配|动态|更新|消息|结果)|无(调价|更新|匹配)|空(报|结果)/, 'boundaries', '没有变化和未能读取来源需要分别处理。', '没有匹配内容时只提醒我，不发送空白结果。来源读取失败要另外标明。'],
  [/转人工|客服接手|答不上|无法回答|没有答案/, 'boundaries', '人工接手需要知道已经查过什么。', '找不到有效依据就说明原因，整理原问题、查过的资料和待核实项，等我确认再转人工。'],
  [/多篇|几篇|多份论文/, 'deliverable', '先在单篇内验证引用能否准确定位。', '第一版先精读单篇论文，按研究方法、结论和局限整理，每条附原文页码。跨篇比较以后再做。'],
  [/页码|原文摘录|引用格式/, 'deliverable', '读者需要能回到原文复核。', '每条结论附论文标题、页码和原文短句。无法识别页码就标注待核实，不猜页码。'],
  [/竞品清单|哪些竞品|哪几款|跟踪哪些/, 'goal', '先把跟踪范围和来源核对清楚，避免混入同名产品。', '先用我指定的一款产品试跑，来源限于我确认的官网和更新日志，不自动扩充清单。'],
  [/调价|价格(变化|调整)|关注范围/, 'deliverable', '不同地区或计价周期的价格不能直接比较。', '先只纳入官方明确公布的调价，列出调整前后价格、生效日期和来源。缺少可比价格时标明原因。'],
  [/哪些来源|信息源|资料来源|来源|数据源|信源|收集渠道/, 'deliverable', '来源清单决定结果能否复核。', '只使用我指定且有权查看的原始资料。记录出处和更新时间，无法核实的内容单列。'],
  [/发送|推送|接收渠道|发给谁|收件人/, 'boundaries', '接收人与渠道需要明确授权。', '先生成仅我可见的草稿。由我选择接收人和渠道，核对内容后再发送。'],
  [/定时|频率|周期|几点|多久一次|时间段/, 'core_loop', '只指定周期还不足以确定具体的触发时间。', '先手动试跑，排期前让我确认频率、时区和第一次运行的时间。'],
  [/隐私|权限|敏感|红线|边界|保密|删除|不能做|合规/, 'boundaries', '先划清只读与会改变外部数据的操作。'],
  [/费用|预算|时限|成本|耗时|时延|模型选择/, 'constraints', '用一次试跑结果估算成本和时限。'],
  [/格式|交付物|输出|拿到什么/, 'deliverable', '先看一份结果，再决定最终的格式。'],
]

const PROFILES = [
  {
    match: /论文|文献精读/,
    goal: '先让我快速判断一篇论文是否值得精读，能直接查回每条结论的原文。',
    users: '先给需要核对论文结论的读者个人使用，默认不共享笔记。',
    core_loop: '我选一篇论文，助手提取方法、结论和局限，每条附页码，由我回到原文核实。',
    constraints: '先处理一篇可识别文字的论文，列出无法识别的页面，不为缺失内容编造引用。',
    deliverable: '一页可编辑的阅读笔记，包含方法、结论、局限和对应的原文页码。',
    boundaries: '只引用我选定的论文，缺少依据时说明未提及，不补写页码。',
    s07: '在我选中的论文里按段落查找，返回原文短句和页码。跨篇引用时标明各自的论文。',
    s17: '逐条核对结论能否定位到原文和页码，缺少出处的结论先标为待确认。',
  },
  {
    kind: 'support', match: /客服|售后|经销商|知识库问答/,
    goal: '先解决手册中有明确依据的常见问题，超出资料范围就交给人工。',
    users: '先给需要查手册的一线人员试用，按原有权限查看资料。',
    core_loop: '先问清产品和问题，查有效手册，附出处作答。查不到就整理成待人工处理的问题。',
    constraints: '第一版只查已授权的有效手册，不直接修改客户订单或办理退款。',
    deliverable: '给出简短答复和有效资料出处，无法核实时给人工客服一份待办摘要。',
    boundaries: '不透露内部资料，不自行承诺赔付。资料冲突时转给人工核对。',
    s07: '按产品型号和政策生效日期筛选有权限查看的手册，引用对应章节。资料冲突时转人工。',
    s17: '检查答复是否附有效资料出处、是否适用当前型号。任一项无法核实就转人工。',
  },
  {
    match: /竞品|周报|每周.*简报/,
    goal: '先让我快速看清这一周值得关注的变化，每条都能打开原文核实。',
    users: '先给负责跟踪这些产品的人试用，确认后再向团队分享。',
    core_loop: '我选定来源，助手汇总本周更新、合并重复消息，生成带链接的简报草稿给我核对。',
    constraints: '第一版只处理选定来源的一周动态。来源不可用时标明缺失，不用传闻补齐。',
    deliverable: '给我一份简报草稿，每条附变化摘要、日期和原文链接。',
    boundaries: '没有可靠来源的消息单列，未经我确认不把简报发给团队。',
    s12: '每周整理一次简报草稿，具体时间和时区由我设置。未经确认不发送。',
    s17: '检查每条动态是否有日期、原文链接，合并重复事件。来源失效时单独标记。',
  },
]

function evidence(task) {
  const r = task.result || {}
  const sources = task.kind === 'audit'
    ? [[r.prd_extract, '对照需求'], [r.intent, '项目推断']]
    : [[r, '当前方案']]
  const facts = {}
  for (const [result, label] of sources) {
    for (const key of Object.keys(FIELDS)) {
      const field = result?.facts?.[key]
      if (facts[key] || field?.status !== '明确' || typeof field.value !== 'string' || !field.value.trim()) continue
      const value = field.value.trim()
      facts[key] = { value, label: field.source === '内置示例' ? '内置示例' : label }
    }
  }
  return facts
}

function domain(facts) {
  for (const key of ['goal', 'deliverable', 'core_loop', 'users']) {
    const matches = PROFILES.filter(profile => profile.match.test(facts[key]?.value || ''))
    if (matches.length === 1) return matches[0]
  }
}

export function decisionQuestions(task) {
  const profile = domain(evidence(task))
  const titles = new Set()
  return (task.questions || []).map(q => {
    const tag = q.text.match(/^【(s\d+)\s+([^】]+)】\s*/i)
    const component = tag?.[1].toLowerCase()
    const raw = q.text.slice(tag?.[0].length || 0).trim()
    const key = raw.match(/^请补充[：:]\s*(\w+)$/)?.[1]
    const field = Object.hasOwn(FIELDS, key) ? key : undefined
    const guide = !component && !field && answerGuide(raw, profile?.kind === 'support')
    const shortTitle = guide && (raw.length > 34 || /[a-z_]{4,}/i.test(raw)) ? guide.title : ''
    const title = COMPONENTS[component]?.[0] || FIELDS[field]?.[1] || shortTitle || raw || q.text
    const text = titles.has(title) ? q.text : title
    titles.add(text)
    const priority = component
      ? component === 's03' || component === 's17' || !!profile?.[component]
      : field !== 'constraints' && (q.category === '需求' || /权限|隐私|发送|审核|确认|验收/.test(raw + ' ' + text))
    return { ...q, original: q.text, guide, text, category: q.category || '需求', field, component, componentName: tag?.[2], priority }
  }).sort((a, b) => Number(b.priority) - Number(a.priority))
}

export function referenceAnswer(task, question) {
  const { component, field, text } = question
  const prior = task.clarification?.answers?.find(item => item.id === question.id && item.text === question.original)
  if (prior?.answer?.trim() && prior.answer.length <= 8000) {
    return { answer: prior.answer, basis: '来自上一版你对同一道题的回答。请核对是否仍适用。' }
  }

  if (question.guide) return { answer: question.guide.answer, basis: question.guide.basis }
  const facts = evidence(task)
  const profile = domain(facts)
  const spec = COMPONENTS[component]
  const topic = !component && !field && TOPICS.find(([pattern]) => pattern.test(text))
  const key = field || spec?.[3] || topic?.[1]
  const answer = topic?.[3] || profile?.[component || key] || spec?.[1] || FIELDS[key]?.[2]
  const rationale = spec?.[2] || topic?.[2] || (field ? '先用一个小范围的例子确认' + FIELDS[field][0] + '。' : '')
  const source = component ? '这会影响「' + question.componentName + '」的选择。' : ''
  if (!answer) {
    return {
      answer: '这项先保留为待确认。请给出一个最小可行的例子和需要我决定的选项，确认后再纳入第一版。',
      basis: source + '当前信息不足以替你确定这项选择，先保留决定权。',
    }
  }
  const factKey = [key, 'goal', 'deliverable', 'core_loop', 'users'].find(k =>
    facts[k] && (k === key || profile?.match.test(facts[k].value)))
  const fact = facts[factKey]
  const quote = fact ? fact.label + '里的' + FIELDS[factKey][0] + '写着「' +
    (fact.value.length > 90 ? fact.value.slice(0, 90) + '…' : fact.value.replace(/[。.!！]+$/, '')) + '」。' : ''
  return { answer, basis: source + quote + rationale }
}

export const notesLimit = 30000
export const answerLimit = 8000
export const replyKey = (task, scopeKey = 'local') => (!scopeKey || scopeKey === 'local'
  ? 'dsh.harness-blueprint.reply.' + task.id
  : 'dsh.harness-blueprint.reply.' + scopeKey + '.' + task.id)

export const playFeedbackKey = (task, scopeKey = 'local') => (!scopeKey || scopeKey === 'local'
  ? 'dsh.harness-blueprint.play-feedback.' + task.id
  : 'dsh.harness-blueprint.play-feedback.' + scopeKey + '.' + task.id)

/**
 * Canonical business-vs-dev question classification shared across DetailView,
 * DecisionPanel, and step badges. Strictly preserves server audience split
 * (including the case where 0 business questions remain and only dev questions exist).
 */
export function classifyQuestions(task) {
  const base = decisionQuestions(task || {})
  const enriched = task?.enrichedQuestions
  const enrichedUsers = Array.isArray(enriched?.users) ? enriched.users : []
  const enrichedDevs = Array.isArray(enriched?.devs) ? enriched.devs : []
  if (!enriched || (enrichedUsers.length === 0 && enrichedDevs.length === 0)) {
    return { userQuestions: base, devQuestions: [] }
  }
  // Build directly from enriched lists so merged/deduplicated questions are never resurrected as unmapped business questions!
  const baseById = new Map(base.map((q) => [q.id, q]))
  const toEntry = (item, audience) => {
    const orig = baseById.get(item.id)
    return {
      ...(orig || { id: item.id, original: item.text || item.plain || '', category: item.category || '需求' }),
      text: item.plain || orig?.text || item.text || '',
      audience,
      priority: item.priorityRank === 1 || Boolean(orig?.priority),
      merged: Array.isArray(item.merged) ? item.merged : [],
    }
  }
  return {
    userQuestions: enrichedUsers.map((item) => toEntry(item, 'user')),
    devQuestions: enrichedDevs.map((item) => toEntry(item, 'dev')),
  }
}

export function readReply(task, storage, scopeKey = 'local') {
  let saved
  try { saved = JSON.parse((storage || window.localStorage).getItem(replyKey(task, scopeKey))) } catch { /* Editing still works without storage. */ }
  const answers = {}
  for (const { id } of task.questions || []) {
    const answer = saved?.answers?.[id]
    if (typeof answer === 'string') answers[id] = answer
  }
  return { notes: typeof saved?.notes === 'string' ? saved.notes : '', answers }
}

export function saveReply(task, draft, storage, scopeKey = 'local') {
  try {
    const local = storage || window.localStorage
    const key = replyKey(task, scopeKey)
    if (draft.notes || Object.values(draft.answers).some(Boolean)) local.setItem(key, JSON.stringify(draft))
    else local.removeItem(key)
    return true
  } catch { return false }
}

export function readPlayFeedback(task, storage, scopeKey = 'local') {
  if (!task?.id) return []
  try {
    const saved = JSON.parse((storage || window.localStorage).getItem(playFeedbackKey(task, scopeKey)))
    return Array.isArray(saved) ? saved.filter((s) => typeof s === 'string' && s.trim()) : []
  } catch {
    return []
  }
}

export function savePlayFeedback(task, list, storage, scopeKey = 'local') {
  if (!task?.id) return false
  try {
    const local = storage || window.localStorage
    const key = playFeedbackKey(task, scopeKey)
    const clean = Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()) : []
    if (clean.length) local.setItem(key, JSON.stringify(clean))
    else local.removeItem(key)
    return true
  } catch {
    return false
  }
}

export function addSuggestion(value, text, limit) {
  if (!text || value.includes(text)) return value
  const next = value + (value && !value.endsWith('\n') ? '\n' : '') + text
  return next.length > limit ? value : next
}

export function decisionPayload(task, draft, extraNotes = '') {
  const notes = [draft.notes.trim(), extraNotes.trim()].filter(Boolean).join('\n\n')
  const answers = {}
  for (const { id } of task.questions || []) {
    const value = draft.answers[id]?.trim()
    if (value) answers[id] = value
  }
  const count = Object.keys(answers).length
  const error = notes.length > notesLimit ? '修改要求和规则合计超过 30,000 字，请精简后再生成。'
    : Object.values(answers).some(value => value.length > answerLimit) ? '单条回答不能超过 8,000 字。' : ''
  return { body: { notes, answers }, count, error, ready: !error && !!(notes || count) }
}

// Stage links point to the questions that survived into this version.
// In a project audit, intent and the supplied requirements can both have unknowns.
export function questionsForStage(task, stage) {
  if (task.status !== 'completed' || !task.questions?.length) return []
  const questions = decisionQuestions(task)
  if (!stage) return questions
  if (stage === 'rules') return questions.filter(q => q.category === '组件')
  if (stage === 'extract' || stage === 'infer') {
    const source = stage === 'infer' ? task.result?.intent : task.result?.prd_extract
    return questions.filter(q => q.category === '需求' &&
      (task.kind === 'audit' ? source?.unknowns?.some(t=>t.trim() === q.original) : stage === 'extract'))
  }
  if (stage === (task.trace?.some(s=>s.id === 'design_retry' && s.status === 'done') ? 'design_retry' : 'design')) {
    return questions.filter(q => q.category === '设计')
  }
  return []
}
