import { FEATURES, formatTemplate, loadPrompt } from './knowledge.js'
import { FEATURE_IDS } from './check-design.js'

export const VOTE_STAGES = ['vote_features_1', 'vote_features_2']
const MIN_CALLS_LEFT = 6

export function voteEnabled(runner, { enabled = false } = {}) {
  if (!enabled) return false
  if (!runner || runner.name === 'mock') return false
  const budget = runner.budget
  if (!budget) return true
  return (budget.maxCalls - budget.calls) >= (VOTE_STAGES.length + MIN_CALLS_LEFT)
}

export function buildVotePrompt(material, featureSchemaText) {
  const extract = loadPrompt('extract')
  const start = extract.indexOf('## 特征问题')
  const end = extract.indexOf('## 待确认清单')
  const rules = start >= 0 && end > start ? extract.slice(start, end).trim() : ''
  const template = loadPrompt('vote_features').replace('@@特征问题@@', rules)
  return formatTemplate(template, {
    features: featureSchemaText || FEATURES.map((f) => `- ${f.id}（→ ${f.component}）：${f.question}`).join('\n'),
    input: material,
  })
}

export function majorityFeatures(first = {}, others = []) {
  const voted = {}
  const changes = []
  const ballotsAll = [first, ...others]

  for (const fid of FEATURE_IDS) {
    const ballots = ballotsAll.map((b) => (b && typeof b[fid] === 'object' && b[fid] !== null ? b[fid] : { value: 'unknown', evidence: '' }))
    const values = ballots.map((b) => String(b.value || 'unknown'))
    const counts = new Map()
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)

    let top = 'unknown'
    let topCount = 0
    for (const [val, cnt] of counts.entries()) {
      if (cnt > topCount) {
        top = val
        topCount = cnt
      }
    }

    const tally = values.join(' / ')
    let pick
    if (topCount * 2 > values.length) {
      pick = ballots.find((b) => String(b.value || 'unknown') === top) || { value: top, evidence: '' }
    } else {
      pick = { value: 'unknown', evidence: `多次独立判断分歧较大（${tally}），先列为待确认` }
    }
    voted[fid] = { value: String(pick.value || 'unknown'), evidence: String(pick.evidence || '') }
    if (voted[fid].value !== values[0]) {
      changes.push(`${fid}：${values[0]} → ${voted[fid].value}（${tally}）`)
    }
  }
  return { voted, changes }
}
