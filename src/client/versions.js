// Only IDs connect versions. A deleted parent can still link its surviving children.
// Old imports sometimes have root_id === id even when parent_id is present.
export function groupBlueprints(tasks) {
  const links = new Map()
  function root(key) {
    while (links.has(key)) {
      const parent = links.get(key)
      if (links.has(parent)) links.set(key, links.get(parent))
      key = parent
    }
    return key
  }
  const key = (task, id) => task.kind + '/' + id
  for (const task of tasks) {
    for (const id of [task.parent_id, task.root_id]) {
      if (!id || id === task.id) continue
      const a = root(key(task, task.id))
      const b = root(key(task, id))
      if (a !== b) links.set(a, b)
    }
  }
  const groups = new Map()
  // A new branch from the first version may be newer than a higher numbered version.
  const recent = [...tasks].sort((a, b) => (b.created || 0) - (a.created || 0) || (b.revision || 1) - (a.revision || 1))
  for (const task of recent) {
    const id = root(key(task, task.id))
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(task)
  }
  return [...groups.values()]
}
