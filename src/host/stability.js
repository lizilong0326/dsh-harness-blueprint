import { FEATURES, FEATURE_BY_ID, formatTemplate, loadPrompt } from './knowledge.js'

export const AFFECTED_STAGE = 'revise_affected'
export const AFFECTED_SCHEMA = {
  type: 'object',
  required: ['affected'],
  properties: {
    affected: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string' },
  },
}

const KEYWORD_MAP = {
  destructive_ops: ['删除', '写入', '修改', '发送', '支付', '退款', '隐私', '权限', '审批', '确认', '拦截'],
  audit_needed: ['审计', '日志', '埋点', '合规', '记录'],
  multi_step: ['多步', '步骤', '进度', '阶段', '计划'],
  context_heavy: ['并行', '大量文件', '长文档', '论文', '探索', '子任务'],
  large_knowledge: ['知识库', '规范', '手册', '检索', '资料库'],
  long_sessions: ['长会话', '长对话', '上下文', '压缩'],
  cross_session_memory: ['记住', '偏好', '跨会话', '历史记录', '记忆'],
  persistent_goals: ['断点', '续跑', '持久化', '长期目标'],
  slow_operations: ['耗时', '异步', '后台', '慢操作'],
  scheduled: ['定时', '每天', '每周', '每小时', 'cron', '调度'],
  parallel_isolated: ['团队', '多 agent', '多agent', '并行', 'worktree'],
  external_ecosystem: ['mcp', '第三方', '外部工具', '插件'],
  fixed_orchestration: ['固定流程', '固定顺序', '流水线', '工作流'],
  auto_completion: ['自动判断', '验收', '评估器', '达标', '合格'],
}

export function extractPreviousFeatures(plan) {
  const out = {}
  const raw = plan?.features || {}
  for (const [fid, val] of Object.entries(raw)) {
    if (Object.hasOwn(FEATURE_BY_ID, fid) && val && typeof val === 'object') {
      out[fid] = { value: String(val.value || 'unknown'), evidence: String(val.evidence || '') }
    }
  }
  return out
}

export async function detectAffectedFeatures(requirement, runner, stages, { explicitComponentIds = [] } = {}) {
  const explicit = new Set()
  for (const cid of explicitComponentIds) {
    const feat = FEATURES.find((f) => f.component === cid)
    if (feat) explicit.add(feat.id)
  }
  const clean = String(requirement || '').trim()
  if (!clean) return explicit

  if (!runner || runner.name === 'mock') {
    const low = clean.toLowerCase()
    for (const [fid, words] of Object.entries(KEYWORD_MAP)) {
      if (words.some((w) => low.includes(w.toLowerCase()))) explicit.add(fid)
    }
    return explicit
  }

  try {
    const featuresText = FEATURES.map((f) => `- ${f.id}：${f.question}`).join('\n')
    const prompt = formatTemplate(loadPrompt('revise_affected'), {
      requirement: clean.slice(0, 8000),
      features: featuresText,
    })
    const data = await stages.run(AFFECTED_STAGE, prompt, AFFECTED_SCHEMA, '稳态分析（识别受影响特征）')
    for (const fid of data.affected || []) {
      if (Object.hasOwn(FEATURE_BY_ID, fid)) explicit.add(fid)
    }
  } catch {
    // On error, fail open and let all features be re-evaluated normally.
    return new Set(Object.keys(FEATURE_BY_ID))
  }
  return explicit
}

/**
 * Computes which parent features should be carried over unchanged during revision
 * so unrelated components do not flip randomly between versions.
 */
export async function computeStableFeatureOverrides(parentPlan, requirement, runner, stages, {
  parentRevision = 1,
  explicitComponentIds = [],
} = {}) {
  const prev = extractPreviousFeatures(parentPlan)
  if (Object.keys(prev).length === 0) {
    return { keep: {}, affected: new Set(Object.keys(FEATURE_BY_ID)) }
  }
  const affected = await detectAffectedFeatures(requirement, runner, stages, { explicitComponentIds })
  const keep = {}
  for (const [fid, val] of Object.entries(prev)) {
    if (affected.has(fid)) continue
    const baseEv = String(val.evidence || '').replace(/^沿用第 \d+ 版判断（本次修改未涉及）[：:]?\s*/, '')
    keep[fid] = {
      value: val.value,
      evidence: `沿用第 ${parentRevision} 版判断（本次修改未涉及）${baseEv ? `：${baseEv}` : ''}`,
    }
  }
  return { keep, affected }
}
