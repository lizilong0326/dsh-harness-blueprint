// Store only explicitly saved ideas in this browser. A project path or a model
// preference must never become part of a reusable idea.
export const IDEAS_KEY = 'dsh.harness-blueprint.ideas.v1'

export function ideasStorageKey(scopeKey = 'local') {
  return !scopeKey || scopeKey === 'local' ? IDEAS_KEY : `${IDEAS_KEY}.${scopeKey}`
}

function validIdea(item) {
  return typeof item?.title === 'string' && typeof item?.input === 'string' && !!item.input.trim()
}

export function readIdeas(storage, scopeKey = 'local') {
  try {
    const data = JSON.parse((storage ?? window.localStorage).getItem(ideasStorageKey(scopeKey)) ?? '[]')
    return Array.isArray(data) && data.every(validIdea) ? data : null
  } catch { return null }
}

export function updateIdeas({ title, input }, remove, storage, scopeKey = 'local') {
  const current = readIdeas(storage, scopeKey)
  if (!current) throw new Error('无法读取本机想法，已保留原内容。请检查本地存储。')
  if (!validIdea({ title, input })) throw new Error('先写一句想法再保存。')
  const next = current.filter(item => item.input.trim() !== input.trim())
  if (!remove) next.unshift({ title, input })
  try {
    const target = storage ?? window.localStorage
    target.setItem(ideasStorageKey(scopeKey), JSON.stringify(next))
  } catch { throw new Error('无法保存到本机，请检查存储空间。原内容已保留。') }
  return next
}

export function taskRequest({ kind, title, input, project, mock, maxCalls, maxTokens }, idea) {
  // Only an explicit Generate action reaches here. A card never submits a
  // concurrent draft, adopts its optional title or includes an audit path.
  return {
    kind: idea ? 'plan' : kind,
    title: idea ? idea.title : title,
    input: idea ? idea.input : input,
    project: !idea && kind === 'audit' ? project : '',
    mock, max_calls: Number(maxCalls), max_tokens: Number(maxTokens),
  }
}
