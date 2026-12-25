import { FEATURES } from './knowledge.js'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isType(data, t) {
  switch (t) {
    case 'object': return isPlainObject(data)
    case 'array': return Array.isArray(data)
    case 'string': return typeof data === 'string'
    case 'integer': return typeof data === 'number' && Number.isInteger(data)
    case 'number': return typeof data === 'number' && Number.isFinite(data)
    case 'boolean': return typeof data === 'boolean'
    case 'null': return data === null
    default: return false
  }
}

function check(schema, data, path, errors) {
  if (Object.hasOwn(schema, 'enum') && !schema.enum.includes(data)) {
    errors.push(`${path}: 期望 ${JSON.stringify(schema.enum)} 之一，实际 ${JSON.stringify(data)}`)
    return
  }
  const typ = schema.type
  if (typ === undefined || typ === null) return
  const types = Array.isArray(typ) ? typ : [typ]
  if (!types.some((t) => isType(data, t))) {
    const actual = data === null ? 'null' : Array.isArray(data) ? 'array' : typeof data
    errors.push(`${path}: 期望类型 ${JSON.stringify(typ)}，实际 ${actual}`)
    return
  }
  if (types.includes('object') && isPlainObject(data)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(data, key)) errors.push(`${path}: 缺少必填字段 ${key}`)
    }
    const props = schema.properties || {}
    for (const [key, sub] of Object.entries(props)) {
      if (Object.hasOwn(data, key)) check(sub, data[key], `${path}.${key}`, errors)
    }
    const extra = schema.additionalProperties
    if (isPlainObject(extra)) {
      for (const [key, value] of Object.entries(data)) {
        if (!Object.hasOwn(props, key)) check(extra, value, `${path}.${key}`, errors)
      }
    } else if (extra === false) {
      for (const key of Object.keys(data)) {
        if (!Object.hasOwn(props, key)) errors.push(`${path}: 不允许的字段 ${key}`)
      }
    }
  }
  if (types.includes('array') && Array.isArray(data)) {
    if (typeof schema.minItems === 'number' && data.length < schema.minItems) {
      errors.push(`${path}: 至少 ${schema.minItems} 项，实际 ${data.length}`)
    }
    if (typeof schema.maxItems === 'number' && data.length > schema.maxItems) {
      errors.push(`${path}: 至多 ${schema.maxItems} 项，实际 ${data.length}`)
    }
    if (isPlainObject(schema.items)) {
      data.forEach((item, i) => check(schema.items, item, `${path}[${i}]`, errors))
    }
  }
  if (types.includes('string') && typeof data === 'string') {
    if (typeof schema.minLength === 'number' && data.length < schema.minLength) {
      errors.push(`${path}: 长度至少 ${schema.minLength}`)
    }
  }
  if ((types.includes('integer') || types.includes('number')) && typeof data === 'number') {
    if (typeof schema.minimum === 'number' && data < schema.minimum) {
      errors.push(`${path}: 不能小于 ${schema.minimum}`)
    }
    if (typeof schema.maximum === 'number' && data > schema.maximum) {
      errors.push(`${path}: 不能大于 ${schema.maximum}`)
    }
  }
}

export function validate(schema, data, path = '$') {
  const errors = []
  check(schema, data, path, errors)
  return errors
}

const FACT = {
  type: 'object',
  required: ['value', 'status'],
  properties: {
    value: { type: 'string' },
    status: { type: 'string', enum: ['明确', '待确认'] },
    source: { type: 'string' },
  },
}

const FEATURE = {
  type: 'object',
  required: ['value'],
  properties: {
    value: { type: 'string', enum: ['yes', 'no', 'later', 'unknown'] },
    evidence: { type: 'string' },
  },
}

export const FACT_IDS = ['goal', 'users', 'core_loop', 'deliverable', 'boundaries', 'constraints']
export const FEATURE_IDS = FEATURES.map((f) => f.id)
const COMPONENT_TO_FEATURE = Object.fromEntries(FEATURES.map((f) => [f.component, f.id]))

/**
 * Normalizes minor structural drift in LLM stage outputs before strict validation:
 * - Maps component IDs (e.g. "s03") to canonical feature IDs ("destructive_ops").
 * - Wraps bare string values ("yes") into { value: "yes", evidence: "" }.
 * - Drops unknown extra keys instead of letting them silently mask missing features.
 * Missing required features are intentionally left missing so validation triggers retry.
 */
export function coerceStageOutput(stage, data) {
  const base = String(stage || '').replace(/_retry$/, '')
  if (!(base === 'extract' || base === 'extract_model' || base === 'infer' || base.startsWith('vote_features')) || !isPlainObject(data)) {
    return data
  }
  const features = data.features
  if (!isPlainObject(features)) return data
  const fixed = {}
  for (const [rawKey, rawVal] of Object.entries(features)) {
    const k = String(rawKey).trim()
    const fid = FEATURE_IDS.includes(k) ? k : COMPONENT_TO_FEATURE[k.toLowerCase()]
    if (!fid) continue
    let val = rawVal
    if (typeof val === 'string') {
      val = { value: val.trim().toLowerCase(), evidence: '' }
    } else if (isPlainObject(val) && typeof val.value === 'string') {
      val = { ...val, value: val.value.trim().toLowerCase() }
    }
    if (!Object.hasOwn(fixed, fid)) fixed[fid] = val
  }
  return { ...data, features: fixed }
}

export const EXTRACT_SCHEMA = {
  type: 'object',
  required: ['title', 'one_liner', 'facts', 'features', 'unknowns'],
  properties: {
    title: { type: 'string', minLength: 1 },
    one_liner: { type: 'string' },
    product_summary: { type: 'string' },
    facts: {
      type: 'object',
      required: FACT_IDS,
      properties: Object.fromEntries(FACT_IDS.map((k) => [k, FACT])),
    },
    features: {
      type: 'object',
      required: FEATURE_IDS,
      additionalProperties: FEATURE,
    },
    unknowns: { type: 'array', items: { type: 'string' } },
  },
}

export const VOTE_SCHEMA = {
  type: 'object',
  required: ['features'],
  properties: {
    features: EXTRACT_SCHEMA.properties.features,
  },
}

const STR_LIST = { type: 'array', items: { type: 'string' } }

export const MODEL_SCHEMA = {
  type: 'object',
  required: ['tools', 'knowledge', 'observation', 'action', 'permissions'],
  properties: Object.fromEntries(['tools', 'knowledge', 'observation', 'action', 'permissions'].map((k) => [k, STR_LIST])),
}

export const EXTRACT_MODEL_SCHEMA = {
  type: 'object',
  required: [...EXTRACT_SCHEMA.required, 'elements'],
  properties: {
    ...EXTRACT_SCHEMA.properties,
    elements: MODEL_SCHEMA,
  },
}

export const DESIGN_SCHEMA = {
  type: 'object',
  required: [
    'tool_list', 'system_prompt', 'context_memory_strategy',
    'security_and_degradation', 'observability', 'tech_stack_and_deployment',
  ],
  properties: {
    tool_list: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'input', 'output', 'side_effect', 'permission', 'layer'],
        properties: {
          name: { type: 'string', minLength: 1 },
          input: { type: 'string' },
          output: { type: 'string' },
          side_effect: { type: 'string' },
          permission: { type: 'string', enum: ['allow', 'ask', 'deny'] },
          layer: { type: 'string' },
        },
      },
    },
    system_prompt: { type: 'string', minLength: 20 },
    context_memory_strategy: { type: 'string' },
    security_and_degradation: { type: 'array', minItems: 1, items: { type: 'string' } },
    observability: {
      type: 'object',
      required: ['logs', 'metrics', 'trajectory'],
      properties: { logs: STR_LIST, metrics: STR_LIST, trajectory: { type: 'string' } },
    },
    tech_stack_and_deployment: { type: 'string' },
    testing: STR_LIST,
    open_questions: STR_LIST,
  },
}

export const REVIEW_SCHEMA = {
  type: 'object',
  required: ['ok', 'issues', 'summary'],
  properties: {
    ok: { type: 'boolean' },
    score: { type: 'integer', minimum: 0, maximum: 100 },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['problem', 'severity'],
        properties: {
          section: { type: 'string' },
          component: { type: 'string' },
          problem: { type: 'string' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
      },
    },
    summary: { type: 'string' },
  },
}
