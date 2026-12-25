// Pin steps to backend stages. Retry and cache events never create a new
// drawing, and optional requirements can be skipped in a project check.
export const phases = {
  plan: [
    ['理解需求', ['extract', 'model']],
    ['设计方案', ['rules', 'design']],
    ['检查并交付', ['review', 'design_retry', 'review_retry', 'render']],
  ],
  audit: [
    ['查看项目', ['scanner', 'infer']],
    ['对照需求', ['extract', 'rules']],
    ['复核并交付', ['audit_review', 'render']],
  ],
}

export const drawingStages = {
  plan: ['extract', 'model', 'rules', 'design', 'review', 'render'],
  audit: ['scanner', 'infer', 'extract', 'rules', 'audit_review', 'render'],
}

export function drawingState(task) {
  const kind = task.kind === 'audit' ? 'audit' : 'plan'
  const trace = (task.trace || []).filter(node => node.included)
  const current = trace.find(node => node.status === 'running') || trace.find(node => node.status !== 'done')
  const done = trace.filter(node => node.status === 'done').length
  const complete = task.status === 'completed'
  let ink = task.status === 'running' ? 1 : 0
  for (const node of trace) {
    if (!['running', 'done', 'failed', 'aborted'].includes(node.status)) continue
    const id = node.id.endsWith('_retry') ? 'review' : node.id
    ink = Math.max(ink, drawingStages[kind].indexOf(id) + 1)
  }
  const groups = phases[kind].map(([label, ids]) => {
    const nodes = trace.filter(node => ids.includes(node.id))
    const finished = nodes.length > 0 && nodes.every(node => node.status === 'done')
    return { label, finished, focused: !complete && ids.includes(current?.id) }
  })
  return { ink: complete ? 7 : Math.min(ink, 6), done, count: trace.length, current, groups }
}
