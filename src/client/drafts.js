// A plan and the requirements against which code is checked are independent documents.
const DRAFT_KEY = 'dsh.harness-blueprint.draft.v2'
const LEGACY_KEY = 'dsh.harness-blueprint.draft.v1'

export function draftStorageKey(scopeKey) {
  return !scopeKey || scopeKey === 'local' ? DRAFT_KEY : `${DRAFT_KEY}.${scopeKey}`
}

function documentFields(value) {
  const text = (field) => typeof value?.[field] === 'string' ? value[field] : ''
  return { title: text('title'), input: text('input') }
}

export function readDrafts(storage, scopeKey = 'local') {
  let record
  const key = draftStorageKey(scopeKey)
  const allowLegacy = !scopeKey || scopeKey === 'local'
  try {
    const source = storage ?? window.localStorage
    record = JSON.parse(source.getItem(key))
    if (!record && allowLegacy) {
      const old = JSON.parse(source.getItem(LEGACY_KEY))
      const kind = old?.kind === 'audit' ? 'audit' : 'plan'
      record = { kind, [kind]: old, project: old?.project }
    }
  } catch { /* A restricted webview can still use in-memory drafts. */ }
  return {
    kind: record?.kind === 'audit' ? 'audit' : 'plan',
    plan: documentFields(record?.plan),
    audit: documentFields(record?.audit),
    project: typeof record?.project === 'string' ? record.project : '',
  }
}

export function saveDrafts(drafts, storage, scopeKey = 'local') {
  try {
    const target = storage ?? window.localStorage
    target.setItem(draftStorageKey(scopeKey), JSON.stringify(drafts))
    return true
  } catch { return false }
}

export function saveDraftBranch(branch, patch, storage, scopeKey = 'local') {
  try {
    const target = storage ?? window.localStorage
    const latest = readDrafts(target, scopeKey)
    const next = { ...latest }
    if (branch === 'plan') {
      next.plan = documentFields({ ...latest.plan, ...patch })
    } else if (branch === 'audit') {
      next.audit = documentFields({ ...latest.audit, ...patch })
    } else if (branch === 'project') {
      next.project = typeof patch === 'string' ? patch : ''
    } else if (branch === 'kind') {
      next.kind = patch === 'audit' ? 'audit' : 'plan'
    }
    target.setItem(draftStorageKey(scopeKey), JSON.stringify(next))
    return true
  } catch { return false }
}

export function validateStart({ kind, project, input, maxCalls, maxTokens }) {
  if (kind === 'audit' && !project.trim()) return '请先选择项目文件夹，或粘贴完整路径。'
  if (kind === 'plan' && !input.trim()) return '先写一句想法，或试试下面的例子。'
  if (input.length > 150000) return '内容超过 15 万字，请精简后再试。'
  if (!Number.isInteger(+maxCalls) || +maxCalls < 1 || +maxCalls > 100) return '请将调用上限设为 1 到 100 的整数。'
  if (!Number.isInteger(+maxTokens) || +maxTokens < 1000 || +maxTokens > 2000000) return '请将 Token 上限设为 1,000 到 2,000,000 的整数。'
  return ''
}

export async function importDocument(file) {
  if (!/\.(md|markdown|txt)$/i.test(file.name)) throw new Error('支持 Markdown 和纯文本文件，请选择 .md、.markdown 或 .txt 文件。')
  if (file.size > 600000) throw new Error('文件超过 600 KB，请精简后导入。')
  const input = await file.text()
  if (!input.trim()) throw new Error('文档内容为空，请换一份文档。')
  if (input.length > 150000) throw new Error('文档超过 15 万字，请精简后导入。')
  return { input, title: file.name.replace(/\.(md|markdown|txt)$/i, '').slice(0, 100) }
}
