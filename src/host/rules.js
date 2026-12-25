import { COMPONENTS, COMPONENT_BY_ID, FEATURES, FEATURE_BY_ID } from './knowledge.js'

export const DECISIONS = ['必选', '二期', '待确认', '放弃']
const VALUE_TO_DECISION = { yes: '必选', later: '二期', unknown: '待确认', no: '放弃' }

export function selectComponents(features = {}) {
  const decisions = []

  for (const comp of COMPONENTS) {
    if (comp.always) {
      decisions.push({
        id: comp.id,
        name: comp.name,
        decision: '必选',
        reason: `${comp.when}（一切基础，恒选）`,
        feature: '',
      })
    }
  }

  for (const feat of FEATURES) {
    const comp = COMPONENT_BY_ID[feat.component]
    const raw = features?.[feat.id] || {}
    const value = Object.hasOwn(VALUE_TO_DECISION, raw.value) ? raw.value : 'unknown'
    const evidence = String(raw.evidence || '').trim()
    const decision = VALUE_TO_DECISION[value]
    let reason
    if (decision === '待确认') {
      reason = `输入未说明：${feat.question}`
    } else if (decision === '放弃') {
      reason = evidence || `输入表明不需要：${comp.when}`
    } else {
      reason = evidence || comp.when
    }
    decisions.push({
      id: comp.id,
      name: comp.name,
      decision,
      reason,
      feature: feat.id,
    })
  }

  const optional = decisions.filter((d) => d.id !== 's01' && d.id !== 's02' && d.id !== 's15')
  const mvp = optional.filter((d) => d.decision === '必选')
  const later = optional.filter((d) => d.decision === '必选' || d.decision === '二期')
  const s15 = COMPONENT_BY_ID.s15
  if (mvp.length >= 3) {
    decisions.push({
      id: 's15',
      name: s15.name,
      decision: '必选',
      reason: `第一版已选 ${mvp.length} 个可选组件（${mvp.map((x) => x.id).join(', ')}），需归一到单一循环`,
      feature: '',
    })
  } else if (later.length >= 3) {
    decisions.push({
      id: 's15',
      name: s15.name,
      decision: '二期',
      reason: `含二期共 ${later.length} 个可选组件，二期集成时需要`,
      feature: '',
    })
  } else {
    decisions.push({
      id: 's15',
      name: s15.name,
      decision: '放弃',
      reason: '可选组件不足 3 个，直接在 loop 里挂接即可',
      feature: '',
    })
  }

  const order = Object.fromEntries(COMPONENTS.map((c, i) => [c.id, i]))
  decisions.sort((a, b) => order[a.id] - order[b.id])
  return decisions
}

export function describeFeature(featureId) {
  return FEATURE_BY_ID[featureId]?.question || featureId
}
