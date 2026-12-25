import { checkDesign } from './check-design.js'
import { ACCEPTANCE, EIGHT_QUESTIONS, FACT_KEYS, FEATURES, FIVE_ELEMENTS, formatTemplate, loadPrompt } from './knowledge.js'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { StageRunner } from './pipeline.js'
import { stageOutput } from './progress.js'
import { renderPlan } from './render.js'
import { selectComponents } from './rules.js'
import { DESIGN_SCHEMA, EXTRACT_MODEL_SCHEMA, EXTRACT_SCHEMA, MODEL_SCHEMA, REVIEW_SCHEMA, VOTE_SCHEMA } from './schema.js'
import { computeStableFeatureOverrides } from './stability.js'
import { assessAgentSuitability } from './suitability.js'
import { VOTE_STAGES, buildVotePrompt, majorityFeatures, voteEnabled } from './vote.js'

export function fmtFactKeys() {
  return Object.entries(FACT_KEYS).map(([k, v]) => `- ${k}：${v}`).join('\n')
}

export function fmtFeatures() {
  return FEATURES.map((f) => `- ${f.id}（→ ${f.component}）：${f.question}`).join('\n')
}

export function fmtQuestions() {
  return EIGHT_QUESTIONS.map((q, i) => `${i + 1}. ${q}`).join('\n')
}

function fmtElements() {
  return Object.entries(FIVE_ELEMENTS).map(([k, v]) => `- ${k}：${v}`).join('\n')
}

function fmtAcceptance() {
  return Object.values(ACCEPTANCE).map(([name, desc]) => `- ${name}：${desc}`).join('\n')
}

export function dump(data) {
  return JSON.stringify(data, null, 2)
}

export async function runPlan(inputText, runner, outDir, {
  resume = false,
  signal,
  speedMode = 'standard',
  helperRunner = null,
  strictVote = false,
  stabilize = true,
  parentPlan = null,
  parentRevision = 1,
  revisionNote = '',
  explicitComponentIds = [],
  onLog = () => {},
  onStageEvent = () => {},
  onComponents = () => {},
} = {}) {
  if (!String(inputText || '').trim()) {
    throw new Error('点子或 PRD 不能为空')
  }
  const mode = speedMode === 'fast' || speedMode === 'deep' ? speedMode : 'standard'
  const effectiveStrictVote = mode === 'deep' ? true : Boolean(strictVote)
  const lightRunner = mode === 'deep' ? runner : (helperRunner || runner)
  const stages = new StageRunner(runner, outDir, {
    resume,
    signal,
    onLog,
    onStageEvent,
    context: { kind: 'plan', input: inputText, strictVote: effectiveStrictVote, speedMode: mode },
  })
  await stages.init()
  await stages.save('input.md', inputText)

  // ① 需求拆解（快速初稿模式合并领域建模为 1 次调用）
  let extractRaw
  let mergedElements = null
  if (mode === 'fast') {
    const combined = await stages.run(
      'extract_model',
      formatTemplate(loadPrompt('extract_model'), {
        fact_keys: fmtFactKeys(),
        features: fmtFeatures(),
        questions: fmtQuestions(),
        elements: fmtElements(),
        input: inputText,
      }),
      EXTRACT_MODEL_SCHEMA,
      '① 需求拆解与领域建模（快速）',
      { traceStage: 'extract' },
    )
    const { elements: els, ...rest } = combined
    extractRaw = rest
    mergedElements = els
    await stages.saveJson('stages/extract.json', extractRaw)
    await stages.saveJson('stages/model.json', mergedElements)
  } else {
    extractRaw = await stages.run(
      'extract',
      formatTemplate(loadPrompt('extract'), {
        fact_keys: fmtFactKeys(),
        features: fmtFeatures(),
        questions: fmtQuestions(),
        input: inputText,
      }),
      EXTRACT_SCHEMA,
      '① 需求拆解',
    )
  }

  let features = { ...(extractRaw.features || {}) }
  let voteChanges = []
  let stabilizedIds = []

  // Optional: 3-vote majority for feature stability (strict / deep mode).
  // On resume, if prior paid vote caches already exist on disk, reuse them even if remaining call budget is tight!
  let hasCachedVotes = false
  if (resume && effectiveStrictVote) {
    try {
      await Promise.all(VOTE_STAGES.map((st) => access(join(outDir, 'stages', `${st}.json`))))
      hasCachedVotes = true
    } catch {
      hasCachedVotes = false
    }
  }
  if (mode !== 'fast' && (hasCachedVotes || voteEnabled(runner, { enabled: effectiveStrictVote }))) {
    const voteStart = Date.now()
    onLog('  ▶ ①b 特征多数票复核（严谨模式）')
    onStageEvent({ stage: 'extract_vote', type: 'activate', detail: '严谨模式：3 票复核关键特征' })
    onStageEvent({ stage: 'extract_vote', type: 'start', startedAt: voteStart, detail: '正在执行特征多数票复核' })
    const votePrompt = buildVotePrompt(inputText, fmtFeatures())
    const extraBallots = []
    for (let i = 0; i < VOTE_STAGES.length; i += 1) {
      const ballot = await stages.run(VOTE_STAGES[i], votePrompt, VOTE_SCHEMA, `特征复核 ${i + 1}/${VOTE_STAGES.length}`)
      extraBallots.push(ballot.features || {})
    }
    const { voted, changes } = majorityFeatures(features, extraBallots)
    features = voted
    voteChanges = changes
    if (changes.length) onLog(`  ↻ 特征多数票改判 ${changes.length} 项`)
    onStageEvent({
      stage: 'extract_vote',
      type: 'done',
      durationMs: Date.now() - voteStart,
      detail: changes.length ? `多数票改判 ${changes.length} 项特征` : '三票结果一致',
    })
  }

  // Optional: carry over unaffected features from parent revision to prevent drift
  if (stabilize && parentPlan && revisionNote) {
    const stabStart = Date.now()
    onStageEvent({ stage: 'stability', type: 'activate', detail: `对照第 ${parentRevision} 版保护未改动特征` })
    onStageEvent({ stage: 'stability', type: 'start', startedAt: stabStart, detail: '正在核对升版特征稳定性' })
    const { keep } = await computeStableFeatureOverrides(parentPlan, revisionNote, lightRunner, stages, {
      parentRevision,
      explicitComponentIds,
    })
    for (const [fid, val] of Object.entries(keep)) {
      features[fid] = val
      stabilizedIds.push(fid)
    }
    if (stabilizedIds.length) {
      onLog(`  ↻ 升版稳态保护：沿用第 ${parentRevision} 版未受影响的 ${stabilizedIds.length} 项特征`)
    }
    onStageEvent({
      stage: 'stability',
      type: 'done',
      durationMs: Date.now() - stabStart,
      detail: stabilizedIds.length ? `保留上一版 ${stabilizedIds.length} 项未变特征` : '本轮改动涉及主要特征',
    })
  }

  const extract = { ...extractRaw, features }

  // ② 领域建模（快速模式已合并，标准模式走轻量辅助模型分流）
  const elements = mergedElements || await stages.run(
    'model',
    formatTemplate(loadPrompt('model'), {
      elements: fmtElements(),
      facts_json: dump(extract.facts),
    }),
    MODEL_SCHEMA,
    '② 领域建模',
    { runner: lightRunner },
  )

  // ③ 组件选型（纯规则，不调模型）
  signal?.throwIfAborted()
  const rulesStart = Date.now()
  onLog('  ▶ ③ 组件选型（规则）')
  onStageEvent({ stage: 'rules', type: 'start', startedAt: rulesStart })
  const decisions = selectComponents(extract.features || {})
  const suitability = assessAgentSuitability(extract, decisions, inputText)
  await stages.saveJson('stages/select.json', { components: decisions, suitability })
  const mvpCount = decisions.filter((d) => d.decision === '必选').length
  onStageEvent({
    stage: 'rules',
    type: 'done',
    output: stageOutput('rules', { components: decisions }),
    durationMs: Date.now() - rulesStart,
    detail: `必选 ${mvpCount} 项 · ${suitability.badge}`,
  })
  onComponents(decisions)

  // ④ 架构设计 + 机械自检 + ⑤ 独立审稿（快速模式跳过独立审稿与重写；标准/深度模式不过审时重写一次）
  let design = {}
  let review = {}
  let designCheck = { errors: [], warnings: [] }
  let attempts = 0
  let feedback = ''
  const maxAttempts = mode === 'fast' ? 1 : 2
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    attempts = attempt + 1
    if (attempt === 1) {
      onStageEvent({ stage: 'design_retry', type: 'activate', detail: '首轮审稿或自检发现硬性问题，触发重写' })
      onStageEvent({ stage: 'review_retry', type: 'activate', detail: '等待重写完成后复审' })
    }
    const designStage = attempt === 0 ? 'design' : 'design_retry'
    const reviewStage = attempt === 0 ? 'review' : 'review_retry'
    design = await stages.run(
      designStage,
      formatTemplate(loadPrompt('design'), {
        title: extract.title,
        one_liner: extract.one_liner || '',
        facts_json: dump(extract.facts),
        elements_json: dump(elements),
        components_json: dump(decisions),
        review_feedback: feedback,
      }),
      DESIGN_SCHEMA,
      attempt === 0 ? '④ 架构设计' : '④ 架构设计（按审稿意见重写）',
    )
    designCheck = checkDesign(elements, design, extract, decisions, inputText)
    if (mode === 'fast') {
      const hardIssues = (designCheck.errors || []).map((e) => ({
        section: '机械自检',
        problem: e,
        severity: 'high',
      }))
      review = {
        ok: hardIssues.length === 0,
        skipped: true,
        score: null,
        issues: hardIssues,
        summary: hardIssues.length
          ? '快速初稿模式已跳过独立审稿，本地机械自检发现待修正项；拍板后可切换「标准」或「深度精审」升级一版。'
          : '快速初稿模式已跳过独立审稿，本地机械自检通过；如需独立复核与多轮打磨可切换「标准」或「深度精审」。',
      }
      break
    }
    const planJson = dump({ facts: extract.facts, elements, components: decisions, design, design_check: designCheck })
    review = await stages.run(
      reviewStage,
      formatTemplate(loadPrompt('review'), {
        acceptance: fmtAcceptance(),
        input: inputText,
        plan_json: planJson,
      }),
      REVIEW_SCHEMA,
      attempt === 0 ? '⑤ 独立审稿' : '⑤ 独立审稿（复审）',
      { runner: lightRunner },
    )
    const needsRetry = !review.ok || (runner.name !== 'mock' && designCheck.errors.length > 0)
    if (!needsRetry) break
    const issues = [
      ...(designCheck.errors || []).map((e) => `- [机械自检-必改] ${e}`),
      ...(review.issues || []).map((i) => `- [${i.severity || ''}] ${i.section || ''}：${i.problem || ''}`),
    ].join('\n')
    feedback = `\n## 上一版审稿与自检意见（必须逐条修正）\n${issues}`
  }

  // 渲染交付
  const renderStart = Date.now()
  onLog('  ▶ 渲染方案文档与结构化产物')
  onStageEvent({ stage: 'render', type: 'start', startedAt: renderStart })
  const budget = runner.budget ? runner.budget.summary() : {}
  const plan = {
    title: extract.title || '未命名产品',
    one_liner: extract.one_liner || '',
    speed_mode: mode,
    suitability,
    facts: extract.facts || {},
    features: extract.features || {},
    unknowns: extract.unknowns || [],
    elements,
    components: decisions,
    design,
    design_check: designCheck,
    review,
    design_attempts: attempts,
    vote_changes: voteChanges,
    stabilized_features: stabilizedIds,
    runner: runner.name || '',
    budget,
  }
  await stages.saveJson('plan.json', plan)
  const docPath = await stages.save('方案.md', renderPlan({ ...plan, extract }))
  onStageEvent({ stage: 'render', type: 'done', durationMs: Date.now() - renderStart, detail: '方案.md · plan.json' })
  onLog('  ✅ 方案已生成')
  return { plan, docPath }
}
