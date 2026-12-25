import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { COMPONENT_BY_ID, COMPONENTS_DIR, FACT_KEYS } from './knowledge.js'
import { buildEnrichedQuestions } from './plain.js'
import { cell } from './render.js'

const SENSITIVE_PATTERNS = [
  { label: '疑似 API Key / 访问令牌', re: /\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}/ },
  { label: '疑似私钥片段', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { label: '疑似本机绝对路径', re: /(?:\/Users\/[^/\s]+\/|\/home\/[^/\s]+\/|\/Volumes\/[^/\s]+\/|[A-Z]:\\Users\\[^\\\s]+\\)/ },
  {
    label: '疑似明文密码或密钥赋值',
    re: /(?:["'](?:api[_-]?key|secret|password|passwd|access[_-]?token)["']\s*[:=]\s*["'][^"'\r\n]{6,}["']|\b(?:api[_-]?key|secret|password|passwd|access[_-]?token)\s*[:=]\s*["']?[^\s,"';}{]{8,}["']?)/i,
  },
]

function sanitizeArchiveSlug(raw, fallback = 'blueprint') {
  const rawStr = String(raw || '')
  if (SENSITIVE_PATTERNS.some((rule) => rule.re.test(rawStr))) return fallback
  const s = slugifyName(rawStr, fallback)
  if (SENSITIVE_PATTERNS.some((rule) => rule.re.test(s))) return fallback
  return s
}

function toolPlainLabel(t) {
  const desc = String(t?.side_effect || t?.output || '').trim()
  if (!desc) return t?.name || '未命名动作'
  const short = desc.split(/[；;。\n]/)[0].trim().slice(0, 38)
  return short || t?.name || '未命名动作'
}

// Transitive component dependencies (upstream handoff discipline: s15->s09, s16->s15->s09)
const COMPONENT_DEPS = {
  s15: ['s09'],
  s16: ['s15', 's09'],
}

const CAPABILITY_PLAIN = {
  s01: '核心对话与工具执行闭环',
  s02: '可扩展工具调用系统',
  s03: '敏感操作权限分级与人工确认',
  s04: '关键操作审计日志与拦截钩子',
  s05: '多步骤任务拆解与进度跟踪',
  s06: '复杂/大材料任务拆分子助手处理',
  s07: '专业知识与技能按需检索加载',
  s08: '长会话自动压缩保留关键信息',
  s09: '跨会话记忆用户偏好与历史决策',
  s10: '任务持久化与断点续跑',
  s11: '耗时操作后台异步执行不阻塞',
  s12: '按计划定时自动触发运行',
  s13: '多 Agent 分工并行协作',
  s14: '外部系统与 MCP 工具生态接入',
  s15: '多机制统一集成循环',
  s16: '固定顺序工作流编排运行时',
  s17: '结果达标自动验收与返工闭环',
}

const AI_DEV_PROMPT = `这个文件夹是一个产品蓝图研发交接包。需求、产品评审结论与 Agent 架构方案都在包内，请按顺序落地：

1. 先阅读「交接说明.md」「PRD.md」「方案.md」，用几句话向我复述你对目标、边界和核心闭环的理解。
2. 「交接说明.md」里标为「需产品/业务拍板」的未决问题，先向我确认不要擅自替我假设；「技术待定项」给出推荐方案及理由。
3. 严格按「方案.md」的组件选型、工具权限（allow / ask / deny）和系统提示词草案搭建最小可运行骨架：附 README、启动命令、.env.example，并优先复用 DeepSeek Harness 底座能力。
4. 参考「参考组件/」中对应目录的 README.md（生产要点）与 code.py（最小实现）按当前业务语言改写，不要机械照抄。
5. 按「方案.md」的测试设计补充核心循环单测与权限红线边界测试，每完成一步说明如何运行验证。
`

export function slugifyName(raw, fallback = 'blueprint') {
  const clean = String(raw || '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)
  return clean || fallback
}

export function expandComponentIds(selectedIds = []) {
  const out = new Set(selectedIds.filter((id) => Object.hasOwn(COMPONENT_BY_ID, id)))
  const queue = [...out]
  while (queue.length) {
    const id = queue.shift()
    for (const dep of COMPONENT_DEPS[id] || []) {
      if (!out.has(dep) && Object.hasOwn(COMPONENT_BY_ID, dep)) {
        out.add(dep)
        queue.push(dep)
      }
    }
  }
  return [...out].sort()
}

export function inspectExportSafety(files = []) {
  const warnings = []
  for (const file of files) {
    const text = typeof file.content === 'string' ? file.content : ''
    if (!text) continue
    for (const rule of SENSITIVE_PATTERNS) {
      if (rule.re.test(text)) {
        warnings.push({ file: file.name, reason: rule.label })
      }
    }
  }
  return warnings
}

/**
 * Deliverable 1: Product Internal Review Doc (产品评审稿)
 */
export function renderProductReviewDoc(plan, task, rewrites = {}) {
  const title = task?.title || plan?.title || '未命名产品'
  const rev = task?.revision || 1
  const facts = plan?.facts || {}
  const { users, devs } = buildEnrichedQuestions(plan, 'plan', rewrites)
  const mvp = (plan?.components || []).filter((c) => c.decision === '必选')
  const later = (plan?.components || []).filter((c) => c.decision === '二期')
  const tools = plan?.design?.tool_list || []
  const out = []
  const w = (line = '') => out.push(line)

  w(`# 产品评审稿 ——「${title}」（第 ${rev} 版）`)
  w()
  w(`> 面向：产品评审会 / 业务决策人 · 生成自：产品蓝图工作台（第 ${rev} 版快照）`)
  w()
  w('## 1. 一句话定位')
  w()
  w(`**${plan?.title || title}**：${plan?.one_liner || '（待补充）'}`)
  w()

  if (plan?.suitability) {
    w('## 2. 是否适合做 Agent（前置评估）')
    w()
    w(`- **评估结论**：${plan.suitability.label}`)
    w(`- **建议形态**：${plan.suitability.recommendedMode}`)
    w(`- **核心判断**：${cell(plan.suitability.summary)}`)
    for (const r of plan.suitability.reasons || []) w(`- ${cell(r)}`)
    w()
  }

  w('## 3. 核心需求事实')
  w()
  w('| 维度 | 当前结论 | 状态 |')
  w('|---|---|---|')
  for (const [key, label] of Object.entries(FACT_KEYS)) {
    const f = facts[key] || {}
    w(`| ${label.split('：')[0]} | ${cell(f.value) || '（待补充）'} | ${f.status || '待确认'} |`)
  }
  w()

  w('## 4. 首版能力范围与二期规划')
  w()
  w('### 首版必选能力')
  for (const c of mvp) {
    w(`- **${CAPABILITY_PLAIN[c.id] || c.name}**（${c.id}）：${cell(c.reason)}`)
  }
  w()
  if (later.length) {
    w('### 二期演进能力')
    for (const c of later) w(`- **${CAPABILITY_PLAIN[c.id] || c.name}**（${c.id}）：${cell(c.reason)}`)
    w()
  }

  w('## 5. 关键操作与人工确认边界')
  w()
  if (tools.length) {
    const permLabel = { allow: '自动执行', ask: '需人工确认', deny: '明确禁止' }
    w('| 业务动作 | 影响与说明 | 授权方式 |')
    w('|---|---|---|')
    for (const t of tools) {
      w(`| ${cell(toolPlainLabel(t))} | ${cell(t.side_effect) || '无外部变更'} | ${permLabel[t.permission] || t.permission} |`)
    }
    w()
  }
  if ((plan?.design?.security_and_degradation || []).length) {
    w('### 异常与兜底规则')
    for (const s of plan.design.security_and_degradation) w(`- ${cell(s)}`)
    w()
  }

  const hasReviewRisk = plan?.review?.ok === false || (plan?.design_check?.errors?.length || 0) > 0
  if (hasReviewRisk) {
    w('### 审稿与自检风险提醒')
    if (plan?.review?.summary) w(`- **独立审稿结论**：${cell(plan.review.summary)}`)
    for (const e of plan?.design_check?.errors || []) w(`- **机械自检**：${cell(e)}`)
    w()
  }

  w(`## 6. 评审会需拍板的问题（共 ${users.length} 项）`)
  w()
  if (users.length === 0) {
    w(hasReviewRisk
      ? '当前无额外业务追问，但上方仍存在审稿/自检风险项，建议核实修订后再进入研发排期。'
      : '当前无业务侧待确认项，可直接进入研发排期。')
  } else {
    users.forEach((q, idx) => {
      const tag = q.priorityRank === 1 ? '【优先拍板】' : ''
      w(`${idx + 1}. ${tag}${q.plain || q.text}`)
    })
  }
  w()
  if (devs.length) {
    w(`> 另有 ${devs.length} 项纯技术待定项已归档至研发交接包，评审会可跳过。`)
    w()
  }

  if ((plan?.design?.testing || []).length || (plan?.design?.observability?.metrics || []).length) {
    w('## 7. 验收与成功指标')
    w()
    for (const m of plan?.design?.observability?.metrics || []) w(`- **核心指标**：${cell(m)}`)
    for (const t of plan?.design?.testing || []) w(`- **验收项**：${cell(t)}`)
    w()
  }
  return out.join('\n')
}

/**
 * Deliverable 2: Solutions / Stakeholder Proposal Doc (方案汇报稿)
 */
export function renderSolutionDeckDoc(plan, task) {
  const title = task?.title || plan?.title || '未命名方案'
  const rev = task?.revision || 1
  const facts = plan?.facts || {}
  const mvp = (plan?.components || []).filter((c) => c.decision === '必选')
  const later = (plan?.components || []).filter((c) => c.decision === '二期')
  const tools = plan?.design?.tool_list || []
  const out = []
  const w = (line = '') => out.push(line)

  w(`# Agent 解决方案汇报稿 ——「${title}」（第 ${rev} 版）`)
  w()
  w('> 面向：业务方 / 解决方案交流与架构汇报 · 由产品蓝图工作台基于同源方案自动生成')
  w()
  w('## 1. 业务目标与场景闭环')
  w()
  w(`- **方案概要**：${cell(plan?.one_liner) || title}`)
  w(`- **核心目标**：${cell(facts.goal?.value) || '待与业务方对齐'}`)
  w(`- **目标角色**：${cell(facts.users?.value) || '待与业务方对齐'}`)
  w(`- **端到端闭环**：${cell(facts.core_loop?.value) || '待与业务方对齐'}`)
  w(`- **核心交付物**：${cell(facts.deliverable?.value) || '待与业务方对齐'}`)
  if (plan?.suitability) {
    w(`- **架构选型建议**：${plan.suitability.label}（${plan.suitability.recommendedMode}）`)
  }
  w()

  w('## 2. 分期建设路线图')
  w()
  w('### 第一阶段（MVP 最小可用闭环）')
  for (const c of mvp) {
    const comp = COMPONENT_BY_ID[c.id]
    w(`- **${CAPABILITY_PLAIN[c.id] || c.name}**：${cell(c.reason)}${comp?.dshPackages?.length ? `（可复用 DSH 底座能力）` : ''}`)
  }
  w()
  w('### 第二阶段（规模化与扩展演进）')
  if (later.length) {
    for (const c of later) w(`- **${CAPABILITY_PLAIN[c.id] || c.name}**：${cell(c.reason)}`)
  } else {
    w('- 第一阶段验证业务价值后，按实际使用频率按需叠加记忆、定时调度与多系统集成。')
  }
  w()

  w('## 3. 安全合规与人工兜底机制')
  w()
  w(`- **明确边界**：${cell(facts.boundaries?.value) || '高风险与写操作默认需经人工确认'}`)
  const askTools = tools.filter((t) => t.permission === 'ask').map((t) => toolPlainLabel(t))
  const denyTools = tools.filter((t) => t.permission === 'deny').map((t) => toolPlainLabel(t))
  if (askTools.length) w(`- **需人工审批环节**：${askTools.join('；')}`)
  if (denyTools.length) w(`- **系统硬拦截红线**：${denyTools.join('；')}`)
  if (plan?.review?.ok === false) {
    w(`- **待复核提醒**：当前方案独立审稿尚未完全通过（${cell(plan.review.summary || '存在高优审稿意见')}），落地前需先核对修订。`)
  }
  if (Array.isArray(plan?.design_check?.errors) && plan.design_check.errors.length > 0) {
    w(`- **机械自检提醒**：发现 ${plan.design_check.errors.length} 项硬检查提醒（${cell(plan.design_check.errors[0])}），落地前需优先处理。`)
  }
  for (const line of plan?.design?.security_and_degradation || []) w(`- ${cell(line)}`)
  w()

  w('## 4. 部署形态与可观测保障')
  w()
  w(`- **部署与集成**：${cell(plan?.design?.tech_stack_and_deployment) || '支持基于 DeepSeek Harness / 企业 AgentOS 统一托管部署'}`)
  const obs = plan?.design?.observability || {}
  if ((obs.metrics || []).length) w(`- **效果度量**：${obs.metrics.map(cell).join('；')}`)
  if ((obs.logs || []).length) w(`- **全链路审计**：${obs.logs.map(cell).join('；')}`)
  w()
  return out.join('\n')
}

/**
 * Unified Product PRD document (PRD.md) preserving original idea + confirmed answers.
 */
export function renderProductPrd(plan, task, inputText = '', historyTasks = []) {
  const title = task?.title || plan?.title || '未命名产品'
  const rev = task?.revision || 1
  const facts = plan?.facts || {}
  const out = []
  const w = (line = '') => out.push(line)

  w(`# ${title} · 产品需求文档（PRD）`)
  w()
  w('| 字段 | 内容 |')
  w('|---|---|')
  w(`| 产品名 | ${cell(title)} |`)
  w(`| 当前版本 | V${rev} |`)
  w(`| 修订编号 | ${task?.id || '—'} |`)
  w(`| 定位 | ${cell(plan?.one_liner)} |`)
  w()
  w('## 1. 原始需求与背景')
  w()
  w((inputText || '').split(/\r?\n\r?\n## 用户补充确认（第 \d+ 版）\r?\n/)[0].trim() || plan?.one_liner || '（无）')
  w()
  w('## 2. 结构化需求事实')
  w()
  for (const [key, label] of Object.entries(FACT_KEYS)) {
    const f = facts[key] || {}
    w(`### ${label.split('：')[0]}`)
    w(`${cell(f.value) || '（待确认）'}${f.status === '待确认' ? ' ⚠️ 待确认' : ''}`)
    w()
  }
  const chain = historyTasks.length ? [...historyTasks].sort((a, b) => (a.revision || 1) - (b.revision || 1)) : [task]
  const revisionsWithClar = chain.filter((t) => (t?.clarification?.answers?.length || 0) > 0 || t?.clarification?.notes)
  if (revisionsWithClar.length) {
    w('## 3. 历次已确认补充')
    w()
    for (const t of revisionsWithClar) {
      w(`### 第 ${t.revision || 1} 版确认`)
      if (t.clarification?.notes) w(`- **统一修订要求**：${t.clarification.notes}`)
      for (const a of t.clarification?.answers || []) w(`- **${cell(a.text)}**：${cell(a.answer)}`)
      w()
    }
  }
  return out.join('\n')
}

function renderIterationLog(task, historyTasks = []) {
  const chain = historyTasks.length ? historyTasks : [task]
  const sorted = [...chain].sort((a, b) => (a.revision || 1) - (b.revision || 1))
  const out = ['# 迭代记录', '']
  for (const t of sorted) {
    const dt = t.created ? new Date(t.created * 1000).toISOString().slice(0, 16).replace('T', ' ') : ''
    out.push(`## V${t.revision || 1}（${t.id} · ${dt}）`)
    if (t.clarification?.notes) out.push(`- 修改要求：${t.clarification.notes}`)
    const ansCount = t.clarification?.answers?.length || 0
    if (ansCount) out.push(`- 补充回答：${ansCount} 题`)
    if (!t.clarification?.notes && !ansCount) out.push('- 初始版本生成')
    out.push('')
  }
  return out.join('\n')
}

function renderHandoffGuide(plan, task, rewrites = {}) {
  const name = task?.title || plan?.title || '未命名产品'
  const rev = task?.revision || 1
  const { users, devs } = buildEnrichedQuestions(plan, 'plan', rewrites)
  const mvp = (plan?.components || []).filter((c) => c.decision === '必选')
  const later = (plan?.components || []).filter((c) => c.decision === '二期')
  const out = []
  const w = (line = '') => out.push(line)

  w(`# ${name} · 研发交接说明（V${rev}）`)
  w()
  w(`> 版本：V${rev}（${task?.id || ''}） · 导出日期：${new Date().toISOString().slice(0, 10)} · 生成自：产品蓝图工作台（DeepSeek Harness）`)
  w()
  w('## 一句话定位')
  w()
  w(plan?.one_liner || name)
  w()
  if (plan?.suitability) {
    w(`> **Agent 适配度评估**：${plan.suitability.label}（建议形态：${plan.suitability.recommendedMode}）`)
    w()
  }
  w('## 交接包目录')
  w()
  w('| 文件 | 用途 |')
  w('|---|---|')
  w('| `PRD.md` | 产品需求文档（含原始需求、硬事实与已确认回答） |')
  w('| `方案.md` | 完整 7 层 Agent 架构方案、工具权限、提示词草案与独立审稿意见 |')
  w('| `产品评审稿.md` | 面向产品/业务评审的一页摘要 |')
  w('| `plan.json` | 同版结构化方案数据 |')
  w('| `迭代记录.md` | 历次修订演进记录 |')
  w('| `参考组件/` | 首版必选组件（含自动补齐的依赖组件）的原理文档与最小实现 |')
  w('| `给AI编程工具的提示词.md` | 可直接复制给 DeepSeek Harness / Claude / Cursor 的开工指令 |')
  w()
  w('## 首版必选组件')
  w()
  w('| 组件 | 选用理由 | DSH 原生包参考 | 参考目录 |')
  w('|---|---|---|---|')
  for (const c of mvp) {
    const meta = COMPONENT_BY_ID[c.id]
    w(`| ${c.id} ${c.name} | ${cell(c.reason)} | \`${(meta?.dshPackages || []).join(' / ') || '—'}\` | \`参考组件/${meta?.folder || c.id}/\` |`)
  }
  w()
  if (later.length) {
    w(`二期扩展：${later.map((c) => `${c.id} ${c.name}`).join('、')}（首版先留扩展口，不急于实现）。`)
    w()
  }
  w(`## 需产品/业务拍板的未决项（${users.length}）`)
  w()
  if (users.length) {
    users.forEach((q, i) => w(`${i + 1}. ${q.plain || q.text}`))
  } else {
    w('暂无业务待确认项。')
  }
  w()
  w(`## 技术待定项（${devs.length}，由研发评估）`)
  w()
  if (devs.length) {
    devs.forEach((q, i) => w(`${i + 1}. ${q.text}`))
  } else {
    w('暂无额外技术待定项。')
  }
  w()
  w('## 建议开工方式')
  w()
  w('```text')
  w(AI_DEV_PROMPT.trim())
  w('```')
  w()
  return out.join('\n')
}

// ---------------------------------------------------------------------------
// Zero-dependency pure-Node ZIP builder (CRC32 + deflateRawSync)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[i] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export function createZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content ?? ''), 'utf8')
    const compressed = deflateRawSync(rawBuf, { level: 6 })
    const crc = crc32(rawBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8) // deflate
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(rawBuf.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(rawBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

/**
 * Prepares the complete handoff bundle entries + manifest + safety warnings.
 */
export async function prepareHandoffBundle({ task, taskDir, plan, rewrites = {}, historyTasks = [] }) {
  if (!plan || Object.keys(plan).length === 0 || task?.kind !== 'plan' || (task?.status && task.status !== 'completed')) {
    throw Object.assign(new Error('仅已完成的产品方案支持导出研发交接包。'), { status: 400 })
  }
  const slug = sanitizeArchiveSlug(task.title || plan.title, 'blueprint')
  const rev = task.revision || 1
  const rootDir = `${slug}-交接包-V${rev}`

  const inputText = await readFile(join(taskDir, 'input.md'), 'utf8').catch(() => '')
  const planMd = await readFile(join(taskDir, '方案.md'), 'utf8').catch(() => '')
  if (!planMd.trim()) {
    throw Object.assign(new Error('当前蓝图缺少完整的方案文档（方案.md），暂不可打包导出。'), { status: 400 })
  }
  const prdMd = renderProductPrd(plan, task, inputText, historyTasks)
  const reviewMd = renderProductReviewDoc(plan, task, rewrites)
  const solutionMd = renderSolutionDeckDoc(plan, task)
  const guideMd = renderHandoffGuide(plan, task, rewrites)
  const logMd = renderIterationLog(task, historyTasks)

  const mvpIds = (plan.components || []).filter((c) => c.decision === '必选').map((c) => c.id)
  const compIds = expandComponentIds(mvpIds)

  const entries = [
    { name: `${rootDir}/交接说明.md`, content: guideMd, kind: 'doc' },
    { name: `${rootDir}/给AI编程工具的提示词.md`, content: AI_DEV_PROMPT, kind: 'doc' },
    { name: `${rootDir}/PRD.md`, content: prdMd, kind: 'doc' },
    { name: `${rootDir}/方案.md`, content: planMd, kind: 'doc' },
    { name: `${rootDir}/产品评审稿.md`, content: reviewMd, kind: 'doc' },
    { name: `${rootDir}/方案汇报稿.md`, content: solutionMd, kind: 'doc' },
    { name: `${rootDir}/plan.json`, content: JSON.stringify(plan, null, 2), kind: 'data' },
    { name: `${rootDir}/迭代记录.md`, content: logMd, kind: 'doc' },
  ]

  for (const cid of compIds) {
    const comp = COMPONENT_BY_ID[cid]
    if (!comp) continue
    const readme = await readFile(join(COMPONENTS_DIR, comp.folder, 'README.md'), 'utf8').catch(() => '')
    const code = await readFile(join(COMPONENTS_DIR, comp.folder, 'code.py'), 'utf8').catch(() => '')
    if (readme) entries.push({ name: `${rootDir}/参考组件/${comp.folder}/README.md`, content: readme, kind: 'component' })
    if (code) entries.push({ name: `${rootDir}/参考组件/${comp.folder}/code.py`, content: code, kind: 'component' })
  }

  // The archive root is derived from user input and may itself contain a secret.
  const safetyWarnings = inspectExportSafety(entries.filter((e) => e.kind !== 'component'))
    .map(({ file, reason }) => ({ file: file.slice(rootDir.length + 1), reason }))
  const tokenHash = createHash('sha256')
  tokenHash.update(JSON.stringify(safetyWarnings))
  for (const e of entries) {
    if (e.kind !== 'component') {
      tokenHash.update(e.name)
      tokenHash.update(String(e.content || ''))
    }
  }
  const safetyToken = tokenHash.digest('hex').slice(0, 16)
  const { users, devs } = buildEnrichedQuestions(plan, 'plan', rewrites)

  return {
    filename: `${rootDir}.zip`,
    rootDir,
    entries,
    componentIds: compIds,
    manifest: entries.map((e) => ({ name: e.name, bytes: Buffer.byteLength(e.content, 'utf8'), kind: e.kind })),
    safetyWarnings,
    safetyToken,
    pendingCounts: { user: users.length, dev: devs.length },
    buildZip: () => createZipBuffer(entries),
  }
}
