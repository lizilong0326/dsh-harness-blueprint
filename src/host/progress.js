import { COMPONENT_BY_ID, FIVE_ELEMENTS } from './knowledge.js'
import { DECISIONS } from './rules.js'
import { FACT_IDS } from './schema.js'

// Free text can echo input or snippets from an audit. Drop the whole field on
// obvious credentials, paths or model internals, before applying length limits.
const PRIVATE_TEXT = [
  /<\/?(?:think|thinking|reasoning|analysis)\b|-----BEGIN .*PRIVATE KEY/i,
  /(?:bearer|basic)\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{6,}/i,
  /(?:api[-_ ]?key|access[-_ ]?key|token|secret|password|passwd|authorization|cookie|密钥|密码|令牌)["']?\s*(?:[:=：]|是|为)\s*\S/i,
  /[\w.+-]+@[\w.-]+\.\w+|\b1[3-9]\d{9}\b/,
  /[a-z]:\\|\\\\|(?:^|[\s:：'"（(])(?:~|\.\.?)?[\\/]\S|\/[^\s/]+\/|[\\/][\w.-]+\.\w+|[\w-]+\.\w+:\d+/i,
]

function text(value) {
  if (typeof value !== 'string') return ''
  if (value.length > 4096 || PRIVATE_TEXT.some((pattern) => pattern.test(value))) return '（已隐藏）'
  return value.length > 280 ? value.slice(0, 279) + '…' : value.trim()
}

const list = (items, limit = 12) => Array.isArray(items) ? items.slice(0, limit) : []
const lines = (items) => list(items).map(text).filter(Boolean)
const knownComponent = (item) => typeof item?.id === 'string' && Object.hasOwn(COMPONENT_BY_ID, item.id)

// Earlier completed tasks have only their final structured report. For a
// rewritten design that report cannot tell us what the first draft contained.
export function reportStages(kind, result, trace) {
  if (!result) return {}
  if (kind === 'audit') {
    return {
      scanner: result.inventory, infer: result.intent, extract: result.prd_extract,
      rules: result, audit_review: result.review,
    }
  }
  const retry = result.design_attempts > 1 || trace.some((n) => n.id === 'review_retry' && n.status === 'done')
  return {
    extract: result, model: result.elements, rules: result,
    [retry ? 'design_retry' : 'design']: result.design,
    [retry ? 'review_retry' : 'review']: result.review,
  }
}

// Only projections of completed, validated stages enter task metadata. Project
// again when loading from disk, as the metadata may have been imported.
export function stageOutput(stage, data) {
  if (!data || typeof data !== 'object') return null
  switch (stage) {
    case 'scanner':
      return Number.isSafeInteger(data.file_count) && data.file_count >= 0 ? { file_count: data.file_count } : null
    case 'infer':
    case 'extract': {
      const facts = {}
      for (const key of FACT_IDS) {
        const fact = data.facts?.[key]
        if (fact) facts[key] = { value: text(fact.value), status: fact.status === '明确' ? '明确' : '待确认' }
      }
      return {
        title: text(data.title), one_liner: text(data.one_liner) || text(data.product_summary),
        facts, unknowns: lines(data.unknowns),
      }
    }
    case 'model':
      return Object.fromEntries(Object.keys(FIVE_ELEMENTS).map((key) => [key, lines(data[key])]))
    case 'rules': {
      const components = list(data.components, 17)
        .filter((item) => knownComponent(item) && DECISIONS.includes(item.decision))
        .map(({ id, decision, reason }) => ({ id, name: COMPONENT_BY_ID[id].name, decision, reason: text(reason) }))
      const result = { components }
      if (Number.isFinite(data.completion) && data.completion >= 0 && data.completion <= 1) {
        result.completion = data.completion
        result.gaps = list(data.gaps, 17).filter(knownComponent).map(({ id, priority, verdict, status }) => ({
          id, name: COMPONENT_BY_ID[id].name, priority: text(priority), status: text(verdict ?? status),
        }))
      }
      return result
    }
    case 'design':
    case 'design_retry':
      return {
        tool_list: list(data.tool_list).map((tool) => ({ name: text(tool?.name), permission: text(tool?.permission) })),
        security_and_degradation: lines(data.security_and_degradation),
        testing: lines(data.testing),
        open_questions: lines(data.open_questions),
      }
    case 'review':
    case 'review_retry':
    case 'audit_review':
      if (typeof data.ok !== 'boolean') return null
      return {
        ok: data.ok,
        ...(Number.isInteger(data.score) && data.score >= 0 && data.score <= 100 ? { score: data.score } : {}),
        summary: text(data.summary),
        issues: list(data.issues).map((issue) => ({ severity: text(issue?.severity), problem: text(issue?.problem) })),
      }
    default:
      return null
  }
}
