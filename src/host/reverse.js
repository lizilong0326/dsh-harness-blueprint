import { basename, resolve } from 'node:path'
import { dump, fmtFactKeys, fmtFeatures, fmtQuestions } from './forward.js'
import { ACCEPTANCE, COMPONENT_BY_ID, FACT_KEYS, formatTemplate, loadPrompt } from './knowledge.js'
import { StageRunner } from './pipeline.js'
import { stageOutput } from './progress.js'
import { cell } from './render.js'
import { describeFeature, selectComponents } from './rules.js'
import { inventoryBrief, scanProject } from './scanner.js'
import { EXTRACT_SCHEMA, REVIEW_SCHEMA } from './schema.js'

const GAP_MATRIX = {
  '必选:none': ['缺失', 'P0'],
  '必选:weak': ['薄弱', 'P1'],
  '必选:strong': ['已具备', '-'],
  '二期:none': ['二期补齐', 'P2'],
  '二期:weak': ['二期加固', 'P2'],
  '二期:strong': ['已具备', '-'],
  '待确认:none': ['待确认', '?'],
  '待确认:weak': ['已有雏形，需确认是否要', '?'],
  '待确认:strong': ['已具备，需确认是否要', '?'],
  '放弃:none': ['不需要', '-'],
  '放弃:weak': ['可能多余', 'info'],
  '放弃:strong': ['可能多余', 'info'],
}
const SCORE = { strong: 1.0, weak: 0.5, none: 0.0 }
const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2, '?': 3, info: 4, '-': 5 }

export function compare(decisions, inventory) {
  const gaps = []
  let score = 0
  let total = 0
  for (const d of decisions) {
    const sig = inventory.components?.[d.id]
    const present = sig?.strength || 'none'
    const [verdict, priority] = GAP_MATRIX[`${d.decision}:${present}`] || ['待确认', '?']
    const comp = COMPONENT_BY_ID[d.id]
    const evidence = (sig?.hits || []).slice(0, 4).map((h) => `${h.file}:${h.line} \`${h.text}\``)
    gaps.push({
      id: d.id,
      name: d.name,
      expected: d.decision,
      present,
      verdict,
      priority,
      reason: d.reason,
      evidence,
      readme: comp?.readme || '',
    })
    if (d.decision === '必选') {
      total += 1
      score += SCORE[present] || 0
    }
  }
  const completion = total ? Math.round((score / total) * 100) / 100 : 0
  gaps.sort((a, b) => (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]) || a.id.localeCompare(b.id))
  return { gaps, completion }
}

function elementsMissing(intent, inventory) {
  const missing = []
  const comps = inventory.components || {}
  if (comps.s02?.strength === 'none') missing.push('工具：没有扫描到任何工具定义（input_schema / tools=[...]）')
  const hasKnowledgeUnknown = (intent.unknowns || []).some((u) => u.includes('知识') || u.toLowerCase().includes('knowledge'))
  if (comps.s07?.strength === 'none' && !hasKnowledgeUnknown) {
    missing.push('知识：没有扫描到知识库、技能或检索的痕迹，领域知识从哪来不明')
  }
  if (inventory.acceptance?.observable?.status === 'fail') {
    missing.push('观察：没有日志、指标或轨迹记录，无法确认动作产生了预期效果')
  }
  if (!inventory.llm_sdks || Object.keys(inventory.llm_sdks).length === 0) {
    missing.push('行动：没有扫描到任何模型 SDK 调用，这个项目可能还不是 Agent')
  }
  if (comps.s03?.strength === 'none') missing.push('权限：没有权限检查、路径安全或审批的痕迹，默认全开')
  return missing
}

function grade(completion, sdkFound) {
  if (!sdkFound) return '还不是 Agent：没有扫描到模型调用'
  if (completion >= 0.9) return '接近完整的 Agent Harness'
  if (completion >= 0.6) return '有骨架，缺关键机制'
  if (completion >= 0.3) return '只有雏形'
  return '离 Agent Harness 还很远'
}

export function renderAudit(audit) {
  const out = []
  const w = (line = '') => out.push(line)
  const intent = audit.intent || {}
  const sdkFound = Boolean(audit.inventory?.llm_sdks && Object.keys(audit.inventory.llm_sdks).length > 0)
  const pct = Math.round((audit.completion || 0) * 100)

  w(`# Agent Harness 差距报告 ——「${audit.title}」`)
  w()
  w(`> 项目路径：\`${audit.root}\``)
  w(`> 推导引擎：Harness Blueprint (DSH) · 模型：${audit.runner}`)
  w('> 本报告基于静态扫描线索，未运行被检查项目；完成度是组件信号覆盖率，不代表生产验收通过。')
  if (audit.runner === 'mock') w('> 离线演示：文字与审稿为占位结果，未进行真实模型语义判断。')
  if (audit.prd_extract) w('> 对照依据：用户提供的 PRD（组件「应有」按 PRD 判定）')
  w()
  w('## 一句话判定')
  w()
  w(`**${grade(audit.completion || 0, sdkFound)}。** 必选组件完成度 **${pct}%**。`)
  w()
  w('## 它现在是什么')
  w()
  w(cell(intent.product_summary) || cell(intent.one_liner))
  w()

  const facts = intent.facts || {}
  w('| 维度 | 反推结论 | 状态 |')
  w('|---|---|---|')
  for (const [key, label] of Object.entries(FACT_KEYS)) {
    const f = facts[key] || {}
    w(`| ${label.split('：')[0]} | ${cell(f.value) || '（空）'} | ${f.status || '待确认'} |`)
  }
  w()

  w('## 组件差距表（按优先级）')
  w()
  w('| 优先级 | 组件 | 应有 | 现状 | 判定 | 为什么这类产品需要它 | 去哪看 |')
  w('|---|---|---|---|---|---|---|')
  const presentMark = { strong: '✅ 有', weak: '🟡 弱', none: '❌ 无' }
  for (const g of audit.gaps || []) {
    w(`| ${g.priority} | ${g.id} ${g.name} | ${g.expected} | ${presentMark[g.present] || g.present} | ${g.verdict} | ${cell(g.reason)} | ${g.readme} |`)
  }
  w()

  w('## 五要素空位')
  w()
  if (audit.elements_missing?.length) {
    for (const m of audit.elements_missing) w(`- ${m}`)
  } else {
    w('五要素都能在项目里找到对应痕迹。')
  }
  w()

  w('## 六条验收标准')
  w()
  w('| 标准 | 要求 | 结果 | 证据 |')
  w('|---|---|---|---|')
  const mark = { pass: '✅ 通过', partial: '🟡 部分', fail: '❌ 不过' }
  for (const [key, [name, desc]] of Object.entries(ACCEPTANCE)) {
    const a = audit.acceptance?.[key] || {}
    w(`| ${name} | ${desc} | ${mark[a.status] || '?'} | ${cell((a.evidence || []).slice(0, 3).join('、'))} |`)
  }
  w()

  w('## 建议下一步（按顺序做）')
  w()
  let n = 0
  for (const g of audit.gaps || []) {
    if (g.priority === 'P0' || g.priority === 'P1') {
      n += 1
      const comp = COMPONENT_BY_ID[g.id]
      w(`${n}. **${g.verdict}：${g.id} ${g.name}** —— ${comp?.one_liner}。生产级要点：${comp?.production_points}。参考 \`${comp?.readme}\`。`)
    }
  }
  for (const [key, [name, desc]] of Object.entries(ACCEPTANCE)) {
    if (audit.acceptance?.[key]?.status === 'fail') {
      n += 1
      w(`${n}. **补齐验收：${name}** —— ${desc}。`)
    }
  }
  if (n === 0) w('没有 P0 / P1 差距。可以对照「二期」项和待确认项继续演进。')
  w()

  const pending = (audit.gaps || []).filter((g) => g.priority === '?')
  const unknowns = intent.unknowns || []
  if (pending.length || unknowns.length) {
    w('## 需要项目作者回答的问题')
    w()
    let k = 0
    for (const u of unknowns) {
      k += 1
      w(`${k}. ${u}`)
    }
    for (const g of pending) {
      k += 1
      const feature = (audit.components || []).find((d) => d.id === g.id)?.feature || ''
      w(`${k}. 【${g.id} ${g.name}】${describeFeature(feature)}（现状：${presentMark[g.present]}）`)
    }
    w()
  }

  w('## 独立复核意见')
  w()
  const r = audit.review || {}
  w(`- 结论：${r.ok ? '✅ 复核通过' : '❌ 复核有异议'}`)
  w(`- 总评：${cell(r.summary)}`)
  for (const issue of r.issues || []) {
    w(`- [${issue.severity || ''}] ${issue.component || ''}：${cell(issue.problem)}`)
  }
  w()

  w('## 证据附录')
  w()
  for (const g of audit.gaps || []) {
    if (g.evidence?.length) w(`- **${g.id} ${g.name}**：${g.evidence.slice(0, 3).join('；')}`)
  }
  const sdks = audit.inventory?.llm_sdks || {}
  if (Object.keys(sdks).length) {
    w(`- **模型 SDK**：${Object.entries(sdks).map(([k, v]) => `${k}（${v.join(', ')}）`).join('；')}`)
  }
  w()

  if (audit.budget && Object.keys(audit.budget).length > 0) {
    const b = audit.budget
    w(`本次审计消耗：模型调用 ${b.calls || 0} 次，输入 ${b.input_tokens || 0} tokens，输出 ${b.output_tokens || 0} tokens。`)
    w()
  }
  w('附：`本该有的PRD.md` 可以直接作为正向推导输入，生成完整方案。')
  w()
  return out.join('\n')
}

export function renderShouldHavePrd(audit) {
  const intent = audit.prd_extract || audit.intent || {}
  const facts = intent.facts || {}
  const out = [
    `# ${audit.title}`,
    '',
    `> ${intent.one_liner || ''}`,
    '',
    '本文档由 Harness Blueprint 反向推导生成：这是该项目「本该有」的需求描述。请核对并补全「待确认」项，然后发起正向推导。',
    '',
  ]
  for (const [key, label] of Object.entries(FACT_KEYS)) {
    const f = facts[key] || {}
    out.push(`## ${label.split('：')[0]}`, '', (cell(f.value) || '（待确认）') + (f.status === '明确' ? '' : '  ⚠️ 待确认'), '')
  }
  if (intent.unknowns?.length) {
    out.push('## 待确认', '')
    for (const u of intent.unknowns) out.push(`- ${u}`)
    out.push('')
  }
  return out.join('\n')
}

export async function runAudit(projectInput, runner, outDir, {
  prdText = '',
  auditNotes = '',
  resume = false,
  signal,
  onLog = () => {},
  onStageEvent = () => {},
  onComponents = () => {},
} = {}) {
  const project = resolve(projectInput)
  const scanStart = Date.now()
  onLog('  ▶ ① 盘点项目（本地扫描，不调模型）')
  onStageEvent({ stage: 'scanner', type: 'start', startedAt: scanStart })
  let inventory
  try {
    inventory = await scanProject(project, {
      signal,
      onDirectory: (relDir, count) => {
        onStageEvent({ stage: 'scanner', type: 'progress', detail: `正在扫描 ${relDir}（${count} 文件）` })
      },
    })
  } catch (err) {
    onStageEvent({
      stage: 'scanner',
      type: err?.name === 'AbortError' ? 'aborted' : 'error',
      durationMs: Date.now() - scanStart,
      error: err?.message || String(err),
    })
    throw err
  }
  onStageEvent({
    stage: 'scanner',
    type: 'done',
    output: stageOutput('scanner', inventory),
    durationMs: Date.now() - scanStart,
    detail: `共扫描 ${inventory.file_count} 个文件`,
  })

  const cleanPrd = String(prdText || '').trim()
  const cleanNotes = String(auditNotes || '').trim()
  const stages = new StageRunner(runner, outDir, {
    resume,
    signal,
    onLog,
    onStageEvent,
    context: { kind: 'audit', inventory, prd: cleanPrd || null, auditNotes: cleanNotes || null },
  })
  await stages.init()
  await stages.saveJson('inventory.json', inventory)

  const brief = inventoryBrief(inventory)
  const notesBlock = cleanNotes
    ? `\n\n## 用户指定的重点检查方向（仅作为检查侧重点，不代表已有完整 PRD）\n${cleanNotes}`
    : ''
  const intent = await stages.run(
    'infer',
    formatTemplate(loadPrompt('infer'), {
      fact_keys: fmtFactKeys(),
      features: fmtFeatures(),
      readme: (inventory.readme || '（没有 README）') + notesBlock,
      tree: inventory.tree,
      inventory_json: dump(brief),
    }),
    EXTRACT_SCHEMA,
    '② 反推项目意图',
  )

  let prdExtract = null
  let features = intent.features || {}
  if (cleanPrd) {
    await stages.save('prd.md', cleanPrd)
    prdExtract = await stages.run(
      'extract',
      formatTemplate(loadPrompt('extract'), {
        fact_keys: fmtFactKeys(),
        features: fmtFeatures(),
        questions: fmtQuestions(),
        input: cleanPrd,
      }),
      EXTRACT_SCHEMA,
      "②' 拆解对照 PRD",
    )
    features = prdExtract.features || {}
  }

  const rulesStart = Date.now()
  onLog('  ▶ ③ 算出它应该有什么（规则）')
  onStageEvent({ stage: 'rules', type: 'start', startedAt: rulesStart })
  const decisions = selectComponents(features)
  await stages.saveJson('stages/select.json', { components: decisions })
  const { gaps, completion } = compare(decisions, inventory)
  const missing = elementsMissing(intent, inventory)
  onStageEvent({
    stage: 'rules',
    type: 'done',
    output: stageOutput('rules', { components: decisions, completion, gaps }),
    durationMs: Date.now() - rulesStart,
    detail: `覆盖率 ${Math.round(completion * 100)}%`,
  })
  onComponents(decisions)

  onLog('  ▶ ④ 对照打分')
  const actionGaps = gaps.filter((g) => g.priority === 'P0' || g.priority === 'P1' || g.priority === 'P2')
  const otherGaps = gaps.filter((g) => !(g.priority === 'P0' || g.priority === 'P1' || g.priority === 'P2'))
  const review = await stages.run(
    'audit_review',
    formatTemplate(loadPrompt('audit_review'), {
      intent_json: dump({ title: intent.title, one_liner: intent.one_liner, facts: intent.facts }),
      gaps_json: dump(actionGaps),
      others_json: dump(otherGaps.map((g) => ({ id: g.id, name: g.name, expected: g.expected, present: g.present, verdict: g.verdict }))),
      evidence_json: dump(
        Object.fromEntries(
          Object.entries(inventory.components).map(([k, v]) => [
            k,
            { strength: v.strength, hits: v.hits.slice(0, 5).map((h) => `${h.file}:${h.line}`) },
          ]),
        ),
      ),
    }),
    REVIEW_SCHEMA,
    '⑤ 独立复核',
  )

  const renderStart = Date.now()
  onLog('  ▶ 渲染差距报告与反推 PRD')
  onStageEvent({ stage: 'render', type: 'start', startedAt: renderStart })
  const budget = runner.budget ? runner.budget.summary() : {}
  const audit = {
    root: project,
    title: intent.title || basename(project),
    intent,
    prd_extract: prdExtract,
    components: decisions,
    gaps,
    acceptance: inventory.acceptance,
    elements_missing: missing,
    completion,
    review,
    inventory: brief,
    runner: runner.name || '',
    budget,
  }
  await stages.saveJson('audit.json', audit)
  await stages.save('本该有的PRD.md', renderShouldHavePrd(audit))
  const docPath = await stages.save('差距报告.md', renderAudit(audit))
  onStageEvent({
    stage: 'render',
    type: 'done',
    durationMs: Date.now() - renderStart,
    detail: '差距报告.md · 本该有的PRD.md',
  })
  onLog('  ✅ 差距报告已生成')
  return { audit, docPath }
}
