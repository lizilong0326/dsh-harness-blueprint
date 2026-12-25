import { ACCEPTANCE, COMPONENT_BY_ID, FACT_KEYS, FIVE_ELEMENTS, LAYERS } from './knowledge.js'
import { describeFeature } from './rules.js'

const FACT_LABEL = Object.fromEntries(Object.entries(FACT_KEYS).map(([k, v]) => [k, v.split('：')[0]]))
const ELEMENT_LABEL = Object.fromEntries(Object.entries(FIVE_ELEMENTS).map(([k, v]) => [k, v.split('：')[0]]))

export function cell(text) {
  return String(text ?? '').replace(/\|/g, '／').replace(/\n/g, ' ').trim()
}

function componentsInLayer3(components) {
  const chosen = (components || []).filter((d) => d.decision === '必选')
  return chosen.map((d) => `${d.id} ${d.name}`).join(' + ') || 'loop + 工具'
}

export function architectureNodes(components, toolList, deployment) {
  const tools = toolList || []
  return [
    ['① 交互层', 'CLI / Web / App · 同步或异步（按需求确认）'],
    ['② 产品层', '会话管理 · 请求路由 · 业务逻辑'],
    ['③ Agent 编排层', componentsInLayer3(components)],
    ['④ 模型层', '主模型 · fallback · 成本控制'],
    ['⑤ 能力集成层', tools.filter((t) => t.layer === '⑤' || t.layer === '5').map((t) => t.name).join('、') || '领域工具'],
    ['⑥ 数据层', tools.filter((t) => t.layer === '⑥' || t.layer === '6').map((t) => t.name).join('、') || '会话历史 · 轨迹数据 · 日志指标'],
    ['⑦ 基础设施层', deployment || '部署形态待确认'],
  ]
}

export function renderMermaid(components, toolList, facts, deployment) {
  const esc = (text) => cell(text)
    .replace(/&/g, '#38;')
    .replace(/"/g, '#34;')
    .replace(/</g, '#60;')
    .replace(/>/g, '#62;')

  const users = cell(facts?.users?.value) || '用户（待确认）'
  const lines = ['```mermaid', 'flowchart TD', `    U["${esc(users.slice(0, 60))}"] -->|输入 / 阅读交付物| L1`]
  architectureNodes(components, toolList, deployment).forEach(([name, detail], idx) => {
    lines.push(`    L${idx + 1}["${esc(name)}<br/>${esc(detail)}"]`)
  })
  lines.push(
    '    L1 --> L2', '    L2 --> L3', '    L3 <--> L4', '    L3 --> L5', '    L5 --> L6',
    '    L5 -.->|部署于| L7', '    L6 -.->|部署于| L7', '    subgraph 横切关注点',
    '        SEC["安全边界：权限审批 · 数据红线 · 审计"]',
    '        OBS["可观测性：日志 · 指标 · 轨迹"]', '    end', '```',
  )
  return lines.join('\n')
}

export function renderPlan(plan) {
  const ex = plan.extract || {}
  const facts = ex.facts || {}
  const features = ex.features || {}
  const design = plan.design || {}
  const review = plan.review || {}
  const title = plan.title || ex.title || '未命名产品'
  const out = []
  const w = (line = '') => out.push(line)

  w(`# PRD 推导方案 ——「${title}」`)
  w()
  const status = review.ok ? '方案待确认' : '方案待确认（审稿未完全通过，见文末审稿意见）'
  w(`> 状态：${status}（Step 1–4 已完成，Step 5 代码生成需确认后启动）`)
  w(`> 推导引擎：Harness Blueprint (DSH) · 模型：${plan.runner}`)
  if (plan.runner === 'mock') {
    w('> 离线演示：方案与审稿为占位结果，仅用于预览流程，不能作为真实产品决策依据。')
  }
  w()
  w('## 产品定位（一句话）')
  w()
  w(`**${title}**：${ex.one_liner || plan.one_liner || ''}`)
  w()

  if (plan.suitability) {
    w('## Agent 适配度评估')
    w()
    w(`- **结论**：${plan.suitability.label}（推荐形态：${plan.suitability.recommendedMode}）`)
    w(`- **说明**：${cell(plan.suitability.summary)}`)
    for (const r of plan.suitability.reasons || []) w(`- ${cell(r)}`)
    w()
  }

  const unknowns = [...(ex.unknowns || []), ...(design.open_questions || [])]
  const pendingComponents = (plan.components || []).filter((d) => d.decision === '待确认')
  w('## ⚠️ 待确认清单（答不上就是风险点）')
  w()
  if (!unknowns.length && !pendingComponents.length) {
    w('输入信息完整，无待确认项。')
  }
  let n = 0
  for (const q of unknowns) {
    n += 1
    w(`${n}. ${q}`)
  }
  for (const d of pendingComponents) {
    n += 1
    w(`${n}. 【组件 ${d.id} ${d.name}】${describeFeature(d.feature || '')}`)
  }
  w()

  w('## Step 1 · 需求拆解（提取硬事实）')
  w()
  w('| 维度 | 结论 | 状态 | 出处 |')
  w('|---|---|---|---|')
  for (const [key, label] of Object.entries(FACT_LABEL)) {
    const f = facts[key] || {}
    w(`| ${label} | ${cell(f.value) || '（空）'} | ${f.status || '待确认'} | ${cell(f.source)} |`)
  }
  w()

  w('## Step 2 · 领域建模（映射 Harness 五要素）')
  w()
  w('| 要素 | 内容 |')
  w('|---|---|')
  for (const [key, label] of Object.entries(ELEMENT_LABEL)) {
    const items = plan.elements?.[key] || []
    w(`| **${label}** | ${items.map(cell).join('；') || '（待补充）'} |`)
  }
  w()

  w('## Step 3 · 组件选型（宁可少选）')
  w()
  w('| 组件 | 选否 | 理由 | DSH 原生参考 | 参考 |')
  w('|---|---|---|---|---|')
  const mark = { 必选: '✅ 必选', 二期: '⏸ 二期', 待确认: '❓ 待确认', 放弃: '❌ 放弃' }
  for (const d of plan.components || []) {
    const comp = COMPONENT_BY_ID[d.id]
    const dshRef = comp?.dshPackages?.join(' / ') || '—'
    w(`| ${d.id} ${d.name} | ${mark[d.decision] || d.decision} | ${cell(d.reason)} | \`${dshRef}\` | ${comp?.readme || ''} |`)
  }
  w()
  w('特征判定依据：')
  w()
  for (const [fid, fv] of Object.entries(features)) {
    w(`- \`${fid}\` = ${fv?.value}：${cell(fv?.evidence)}`)
  }
  w()

  w('## Step 4 · 架构设计')
  w()
  w('### 分层架构图（7 层 + 数据流）')
  w()
  w(renderMermaid(plan.components, design.tool_list || [], facts, design.tech_stack_and_deployment || ''))
  w()
  w('| 层 | 名称 | 回答的问题 | 落地锚点 |')
  w('|---|---|---|---|')
  for (const [num, name, q, anchor] of LAYERS) {
    w(`| ${num} | ${name} | ${q} | ${anchor} |`)
  }
  w()

  w('### 工具清单')
  w()
  w('| 工具 | 输入 | 输出 | 副作用 | 权限 | 归属层 |')
  w('|---|---|---|---|---|---|')
  for (const t of design.tool_list || []) {
    w(`| \`${t.name}\` | ${cell(t.input)} | ${cell(t.output)} | ${cell(t.side_effect)} | ${t.permission} | ${t.layer} |`)
  }
  w()

  w('### 系统提示词草案')
  w()
  w('```')
  w(String(design.system_prompt || '').trim())
  w('```')
  w()

  w('### 上下文与记忆策略')
  w()
  w(String(design.context_memory_strategy || '').trim())
  w()

  w('### 安全边界与降级策略')
  w()
  for (const line of design.security_and_degradation || []) {
    w(`- ${line}`)
  }
  w()

  const obs = design.observability || {}
  w('### 可观测性')
  w()
  w(`- 日志：${(obs.logs || []).join('；')}`)
  w(`- 指标：${(obs.metrics || []).join('；')}`)
  w(`- 轨迹：${cell(obs.trajectory)}`)
  w()

  w('### 技术栈与部署形态')
  w()
  w(String(design.tech_stack_and_deployment || '').trim())
  w()

  if (Array.isArray(design.testing) && design.testing.length > 0) {
    w('### 测试与验收设计')
    w()
    for (const line of design.testing) w(`- ${cell(line)}`)
    w()
  }

  w('## 验收标准对照（可落地 vs demo）')
  w()
  w('| 标准 | 要求 | 本方案的对应设计 |')
  w('|---|---|---|')
  const mapping = {
    runnable: design.tech_stack_and_deployment || '',
    fault_tolerant: (design.security_and_degradation || []).slice(0, 3).join('；'),
    observable: [...(obs.logs || []).slice(0, 2), ...(obs.metrics || []).slice(0, 2)].join('；'),
    testable: (design.testing || []).slice(0, 2).join('；') || 'Step 5 骨架层需附核心循环与权限边界的单测',
    deployable: design.tech_stack_and_deployment || '',
    measurable: (obs.metrics || []).join('；'),
  }
  for (const [key, [name, desc]] of Object.entries(ACCEPTANCE)) {
    w(`| ${name} | ${desc} | ${cell(mapping[key]) || '（待补充）'} |`)
  }
  w()

  w('## 独立审稿意见')
  w()
  const verdict = review.skipped
    ? (review.ok ? '⚡ 快速初稿（已跳过独立审稿，本地自检通过）' : '⚠️ 快速初稿（已跳过独立审稿，本地自检有待修正项）')
    : (review.ok ? '✅ 通过' : '❌ 未通过')
  const score = review.score !== undefined && review.score !== null ? `（${review.score} / 100）` : ''
  w(`- 结论：${verdict}${score}，设计稿共 ${plan.design_attempts} 版`)
  w(`- 总评：${cell(review.summary)}`)
  for (const issue of review.issues || []) {
    w(`- [${issue.severity || ''}] ${issue.section || ''}：${cell(issue.problem)}`)
  }
  w()

  if (plan.design_check && ((plan.design_check.errors || []).length || (plan.design_check.warnings || []).length)) {
    w('### 机械一致性自检')
    w()
    for (const err of plan.design_check.errors || []) w(`- [需修正] ${cell(err)}`)
    for (const warn of plan.design_check.warnings || []) w(`- [提醒] ${cell(warn)}`)
    w()
  }

  if (plan.budget && Object.keys(plan.budget).length > 0) {
    const b = plan.budget
    const cacheInfo = (b.cache_read_tokens || b.cache_write_tokens)
      ? `（含缓存读取 ${b.cache_read_tokens || 0} / 写入 ${b.cache_write_tokens || 0}）`
      : ''
    w('## 本次推导消耗')
    w()
    w(`- 模型调用 ${b.calls || 0} 次，输入 ${b.input_tokens || 0} tokens${cacheInfo}，输出 ${b.output_tokens || 0} tokens`)
    w()
  }

  w('## 下一步')
  w()
  w('回答上面的待确认清单，据此修订方案后，再进入 Step 5 代码生成（骨架 → 硬化 → 产品化）。')
  w()
  return out.join('\n')
}
