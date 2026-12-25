// A trace describes work, including future work. Only saved previews and files
// returned by the host are things the user can actually open.
const STAGES = {
  scanner: ['扫描项目文件', '项目文件清单', '只读检查文件和依赖，不运行项目。'],
  infer: ['梳理项目用途', '项目用途推测', '从项目说明和代码线索判断它为谁解决什么问题。'],
  extract: ['梳理需求', '需求清单', '整理使用者、操作过程、预期结果和待确认的问题。'],
  model: ['整理工具和权限', '工具与权限清单', '列出需要的资料、工具，以及哪些操作要经你确认。'],
  rules: ['选择首版能力', '能力清单', '按需求区分首版必需、以后再做和待确认的能力。'],
  design: ['设计方案', '方案初稿', '设计工具的使用方式，并考虑操作失败时如何处理。'],
  review: ['检查方案', '检查意见', '核对需求是否遗漏，检查权限和异常处理。'],
  design_retry: ['按意见修改方案', '修订稿', '根据第一次检查发现的问题修改方案。'],
  review_retry: ['再次检查方案', '复查意见', '核对修改后的方案是否仍有遗漏。'],
  audit_review: ['复核差距', '差距复核意见', '回到代码线索，核实判断依据。'],
  render: ['整理交付文件', '', '把各步结果汇总成文档和结构化数据。'],
}
const AUDIT_STAGES = {
  extract: ['梳理对照需求', '对照需求清单', '整理你提供的需求，作为检查项目的依据。'],
  rules: ['对照项目找差距', '能力与差距清单', '对照需求与代码线索，找出需要核实的部分。'],
}

// Never derive a download URL from a stage path, a model string or a filename
// found only in a log. These names mirror the public file route in service.js.
const FILES = [
  ['方案.md', '完整方案', 'report'],
  ['差距报告.md', '项目差距报告', 'report'],
  ['本该有的PRD.md', '推测的需求文档', 'prd'],
  ['plan.json', '方案数据'],
  ['audit.json', '检查数据'],
  ['inventory.json', '项目文件清单'],
]
const INPUTS = [['input.md', '原始想法与历次补充'], ['prd.md', '对照需求'], ['clarification.json', '本次补充记录']]
const FACTS = { goal: '要解决的问题', users: '谁会用', core_loop: '怎么用', deliverable: '得到什么', boundaries: '使用限制', constraints: '约束条件' }
const ELEMENTS = { tools: '需要的工具', knowledge: '参考资料', observation: '看哪些信息', action: '可执行的操作', permissions: '权限要求' }
const PERMISSIONS = { allow: '允许', ask: '先确认', deny: '禁止' }

const array = value => Array.isArray(value) ? value : []
const text = value => typeof value === 'string' ? value.trim() : ''
const join = list => array(list).map(text).filter(Boolean).join('\n')
const fact = item => text(item?.value ?? item)

function stageRows(id, data, mock) {
  const rows = []
  const add = (name, value) => { if (value) rows.push([name, value]) }
  if (id === 'extract' || id === 'infer') {
    add('用途', text(data.one_liner) || text(data.product_summary))
    for (const [key, name] of Object.entries(FACTS)) {
      const item = data.facts?.[key]
      const value = fact(item)
      if (value) add(name, value + (item?.status === '待确认' ? '（待确认）' : ''))
    }
    add('还要确认', join(data.unknowns))
    if (!rows.length) add('名称', text(data.title))
  } else if (id === 'model') {
    for (const [key, name] of Object.entries(ELEMENTS)) add(name, join(data[key]))
  } else if (id === 'scanner') {
    if (Number.isInteger(data.file_count) && data.file_count >= 0) add('扫描范围', data.file_count.toLocaleString() + ' 个文件')
  } else if (id === 'rules') {
    for (const decision of ['必选', '二期', '待确认', '放弃']) {
      const names = array(data.components).filter(item => item?.decision === decision)
        .map(item => text(item.name) || text(item.id)).filter(Boolean)
      if (names.length) add(decision + '（' + names.length + '）', names.join('、'))
    }
    if (Number.isFinite(data.completion)) add('必选组件线索覆盖率', Math.round(data.completion * 100) + '%（仅按代码线索计算）')
    const gaps = array(data.gaps).filter(g => ['P0', 'P1', 'P2'].includes(g?.priority))
    add('需要核实', join(gaps.map(g => [g.priority, text(g.name) || text(g.id), text(g.status || g.verdict)].filter(Boolean).join(' · '))))
  } else if (id === 'design' || id === 'design_retry') {
    add('工具和权限', join(array(data.tool_list).filter(t => text(t?.name)).map(t => {
      const permission = Object.hasOwn(PERMISSIONS, t.permission) ? PERMISSIONS[t.permission] : text(t.permission)
      return [t.name, permission].filter(Boolean).join(' · ')
    })))
    add('异常处理', join(data.security_and_degradation))
    add('还要确认', join(data.open_questions))
  } else if (['review', 'review_retry', 'audit_review'].includes(id)) {
    if (typeof data.ok === 'boolean') add('检查结果', mock ? '演示数据，未做真实评审' : data.ok ? '通过' : '未通过')
    add('意见', text(data.summary))
    if (!mock && Number.isFinite(data.score)) add('评分', String(data.score))
    add('发现的问题', join(array(data.issues).map(issue => {
      const problem = text(issue?.problem ?? issue)
      return problem && (issue?.severity === 'high' ? '优先核实 · ' : '') + problem
    })))
  }
  return rows
}

// Older reports store only the last design and review. On retry, attributing
// them to the first attempt would make the first check look as if it passed.
function legacyStages(task, steps) {
  const result = task.result || {}
  const audit = task.kind === 'audit'
  const retry = result.design_attempts > 1 || steps.some(s => s.id === 'review_retry' && s.status === 'done')
  const components = result.components || task.components
  return {
    scanner: result.inventory,
    infer: result.intent,
    extract: audit ? result.prd_extract : result.facts || result.one_liner || result.unknowns?.length ? result : null,
    model: result.elements,
    rules: { components, completion: result.completion, gaps: result.gaps },
    [retry ? 'design_retry' : 'design']: result.design,
    [audit ? 'audit_review' : retry ? 'review_retry' : 'review']: result.review,
  }
}

export function processData(task = {}) {
  const live = task.status === 'running' || task.status === 'stopping'
  const catalog = task.kind === 'audit' ? { ...STAGES, ...AUDIT_STAGES } : STAGES
  const trace = array(task.trace).filter(s => text(s?.id)).map(node => {
    const meta = Object.hasOwn(catalog, node.id) ? catalog[node.id] : []
    let status = node.status
    if (!live && status === 'running') status = task.status === 'failed' ? 'error' : 'interrupted'
    return { ...node, status, name: meta[0] || text(node.label) || node.id, hint: meta[2] || text(node.summary) }
  })
  const extra = trace.filter(s => s.included === false || ['skipped', 'conditional'].includes(s.status))
  const steps = trace.filter(s => !extra.includes(s))
  const current = steps.find(s => ['running', 'error', 'interrupted'].includes(s.status))
  const done = steps.filter(s => s.status === 'done').length
  const saved = task.stageOutputs || {}
  // On resume the host validates each cached step again. Old result files
  // alone must not imply that a stage has already passed this validation.
  const fallback = task.stageOutputs ? {} : legacyStages(task, steps)
  const stages = []
  for (const [id, [, title]] of Object.entries(catalog)) {
    const node = trace.find(s => s.id === id)
    if (!title || (node && (node.status !== 'done' || !steps.includes(node)))) continue
    const data = saved[id] || fallback[id]
    if (!data) continue
    const rows = stageRows(id, data, task.mock)
    if (rows.length) stages.push({ id, title, rows, preview: rows[0].join(' · '), cached: node?.cached })
  }
  const names = new Set(array(task.files))
  const available = list => list.filter(([file]) => names.has(file)).map(([file, title, tab]) =>
    ({ id: file, file, title, tab, preview: file }))
  const files = available(FILES)
  const materials = available(INPUTS)
  const inventory = files.find(f => f.file === 'inventory.json')
  const scan = stages.find(s => s.id === 'scanner')
  if (inventory && scan) Object.assign(inventory, { rows: scan.rows, preview: scan.preview })
  const previews = stages.filter(stage => stage !== scan || !inventory)
  const outputs = [...files, ...previews]
  const decisions = stages.some(s => s.id === 'rules') ? array(saved.rules?.components || fallback.rules?.components)
    .filter(c => text(c?.id) && text(c.decision)) : []
  return { steps, extra, current, done, files, materials, stages, previews, outputs, decisions }
}

export function outputCount(task) {
  return processData(task).outputs.length
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  if (ms < 10000) return (ms / 1000).toFixed(1) + ' 秒'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return seconds + ' 秒'
  return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'
}
