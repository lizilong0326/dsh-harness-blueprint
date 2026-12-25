import React, { useMemo, useRef, useState } from 'react'
import { animate } from 'animejs'
import {
  IconChecklist,
  IconPencil,
  IconTrash,
  IconX,
} from '@tabler/icons-react'
import { apiPost } from '../api.js'
import { ArrowRightIcon, ChevronDownIcon, PlusIcon, SearchIcon, UploadIcon } from '../components/Icons.jsx'
import { DeleteTaskDialog, RenameTaskDialog, taskShortTitle } from '../components/TaskDialogs.jsx'
import { useMotionEffect, useReducedMotion } from '../motion.js'
import { groupBlueprints } from '../versions.js'

const STATUS_TEXT = {
  running: '生成中',
  stopping: '正在停止',
  completed: '已完成',
  failed: '未成功',
  stopped: '已停止',
  interrupted: '已中断',
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function fmtDate(ts) {
  return ts && Number.isFinite(new Date(ts * 1000).getTime()) ? dateFormat.format(ts * 1000).replace(/\//g, '.') : ''
}

function summaryText(task) {
  const s = task.summary
  if (!s || task.mock) return ''
  if (task.kind === 'audit') {
    return (s.p0p1Count || 0) + ' 项需要优先核实'
  }
  return (s.reviewOk === false ? '请查看评审意见 · ' : '') + (s.mvpCount || 0) + ' 项首版能力'
}

function visibleCards(root) {
  const cards = Array.from(root.querySelectorAll('.hb-history-group'))
  return cards.map((card) => [card, card.getBoundingClientRect()])
    .filter(([, rect]) => rect.bottom > 0 && rect.top < window.innerHeight)
}

function isRunningTask(task) {
  return task?.status === 'running' || task?.status === 'stopping'
}

function VersionRow({
  task,
  group,
  latest,
  manageMode,
  checked,
  onToggleSelect,
  onOpen,
  onRename,
  onDelete,
}) {
  const running = isRunningTask(task)
  const action = running ? '看进度' : task.status === 'failed' ? '查看原因' : latest ? '打开最新版' : '打开'
  const title = taskShortTitle(task)
  const infoParts = [
    task.kind === 'audit' ? '项目检查' : '产品方案',
    '第 ' + (task.revision || 1) + ' 版',
    fmtDate(task.created),
    task.mock ? '离线演示' : task.model?.split('/').pop(),
    task.imported && '已导入',
  ].filter(Boolean)
  const summary = summaryText(task)
  const pendingCount = task.status === 'completed' ? (task.summary?.questionCount || 0) : 0
  const hasRisk = task.summary?.reviewOk === false || task.summary?.designCheckOk === false
  const badgeCls = task.status === 'completed'
    ? (task.mock ? 'is-muted' : hasRisk ? 'is-warn' : 'is-completed')
    : `is-${task.status}`
  const badgeLabel = task.status === 'completed'
    ? (task.mock ? '离线演示' : hasRisk ? '待核实' : STATUS_TEXT.completed)
    : (STATUS_TEXT[task.status] || task.status)

  return (
    <div className={`hb-version${manageMode ? ' is-manage' : ''}${checked ? ' is-selected' : ''}`}>
      {manageMode && (
        <label className="hb-version-check" title={running ? '运行中的任务需先停止才能删除' : `选择「${title}」第 ${task.revision || 1} 版`}>
          <input
            type="checkbox"
            checked={checked}
            disabled={running}
            aria-label={`选择「${title}」第 ${task.revision || 1} 版`}
            onChange={() => onToggleSelect(task.id)}
          />
        </label>
      )}
      <button
        type="button"
        className="hb-version-open"
        title={task.title + ' · ' + task.id}
        onClick={() => (manageMode ? (!running && onToggleSelect(task.id)) : onOpen(task.id))}
      >
        <span className="hb-version-copy">
          <span className="hb-version-title">
            <strong>{title}</strong>
            <span className={'hb-badge ' + badgeCls}>{badgeLabel}</span>
            {pendingCount > 0 && <span className="hb-badge">待拍板 {pendingCount}</span>}
          </span>
          <span className="hb-version-meta">
            {infoParts.map((part, idx) => (
              <span key={idx} className="hb-version-meta-item">{part}</span>
            ))}
          </span>
          {summary && <span className="hb-version-summary">{summary}</span>}
        </span>
        {!manageMode && <span className="hb-version-action">{action}<ArrowRightIcon size={14} /></span>}
      </button>
      {!manageMode && !running && (
        <div className="hb-version-tools">
          <button
            type="button"
            className="hb-btn hb-btn-ghost hb-btn-icon hb-version-edit"
            aria-label={`重命名「${title}」`}
            title="重命名蓝图"
            onClick={() => onRename(task, group)}
          >
            <IconPencil size={16} stroke={1.75} className="hb-icon" />
          </button>
          <button
            type="button"
            className="hb-btn hb-btn-ghost hb-btn-icon hb-version-delete"
            aria-label={`删除「${title}」第 ${task.revision || 1} 版 · ${fmtDate(task.created)}`}
            title={latest && group.length > 1 ? '删除此版或整组蓝图' : '删除这一版'}
            onClick={() => onDelete(task, latest ? group : [task])}
          >
            <IconTrash size={16} stroke={1.75} className="hb-icon" />
          </button>
        </div>
      )}
    </div>
  )
}

export function HistoryView({
  tasks,
  bootstrap,
  storageScopeKey = 'local',
  onOpenTask,
  onStartCreate,
  onNavigate,
  onRefresh,
  onTasksDeleted,
  onNotify,
}) {
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState('all') // all | plan | audit | mock
  const [importing, setImporting] = useState(false)
  const [manageMode, setManageMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [renameTarget, setRenameTarget] = useState(null) // { task, group }
  const [deleteTarget, setDeleteTarget] = useState(null) // { task, group, batchTasks }

  const groups = useMemo(() => groupBlueprints(tasks), [tasks])
  const q = query.trim().toLowerCase()
  const matches = (t) => !q || (t.title || '').toLowerCase().includes(q) || t.id.toLowerCase().includes(q)
  const filtered = groups.filter((group) => {
    const head = group[0]
    if (kindFilter === 'plan' && head.kind !== 'plan') return false
    if (kindFilter === 'audit' && head.kind !== 'audit') return false
    if (kindFilter === 'mock' && !group.some((t) => t.mock)) return false
    return group.some(matches)
  })

  const visibleDeletableTasks = useMemo(() => {
    const out = []
    for (const group of filtered) {
      for (const t of group) {
        if (!isRunningTask(t) && (kindFilter !== 'mock' || t.mock) && matches(t)) out.push(t)
      }
    }
    return out
  }, [filtered, kindFilter, q])

  const allDeletableMocks = useMemo(
    () => tasks.filter((t) => t.mock && !isRunningTask(t)),
    [tasks],
  )

  const selectedTasks = useMemo(
    () => tasks.filter((t) => selectedIds.has(t.id) && !isRunningTask(t)),
    [tasks, selectedIds],
  )

  const historyRef = useRef(null)
  const beforeFilter = useRef(null)
  const reducedMotion = useReducedMotion()
  const newestTime = useRef(0)
  const newest = groups[0]?.[0]
  const revision = newest?.status === 'completed' && !newest.imported && newest.revision > 1 &&
    groups[0].some((t) => t !== newest && t.id === newest.parent_id) ? newest.id : null

  useMotionEffect(historyRef, (_, root) => {
    if (!newest || newest.created < newestTime.current) return
    newestTime.current = newest.created
    if (!revision || q || kindFilter !== 'all' || importing) return
    const row = root.querySelector('.hb-history-group > .hb-version')
    if (row) {
      animate(row, {
        '--hb-version-glow': [1, 0], y: [-6, 0], duration: 650, ease: 'out(2)',
      })
    }
  }, [newest?.id, revision])

  function filterBy(kind, text) {
    if (kind === kindFilter && text === query) return
    beforeFilter.current = reducedMotion ? null : new WeakMap(visibleCards(historyRef.current))
    setKindFilter(kind)
    setQuery(text)
  }

  useMotionEffect(historyRef, (_, root) => {
    const previous = beforeFilter.current
    if (!previous) return
    beforeFilter.current = null
    for (const [card, rect] of visibleCards(root)) {
      const from = previous.get(card)
      const offset = from ? Math.max(-90, Math.min(90, from.top - rect.top)) : 10
      if (offset) {
        animate(card, {
          y: [offset, 0], opacity: [from ? 0.85 : 0.35, 1], duration: 240, ease: 'out(3)',
        })
      }
    }
  }, [query, kindFilter])

  const handleImport = async () => {
    setImporting(true)
    try {
      const res = await apiPost('/import', {})
      await onRefresh()
      if (res.imported > 0) {
        onNotify(`已导入 ${res.imported} 条历史蓝图${res.skipped ? `（跳过 ${res.skipped} 条已存在）` : ''}。`)
      } else {
        onNotify(`未发现新增蓝图（${res.skipped} 条已存在）。`)
      }
    } catch (err) {
      onNotify(err.message, true)
    } finally {
      setImporting(false)
    }
  }

  function toggleManageMode() {
    setManageMode((v) => {
      if (v) setSelectedIds(new Set())
      return !v
    })
  }

  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectAllVisible() {
    const allChecked = visibleDeletableTasks.length > 0 && visibleDeletableTasks.every((t) => selectedIds.has(t.id))
    if (allChecked) {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const t of visibleDeletableTasks) next.delete(t.id)
        return next
      })
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const t of visibleDeletableTasks) next.add(t.id)
        return next
      })
    }
  }

  function selectAllMocks() {
    setSelectedIds(new Set(allDeletableMocks.map((t) => t.id)))
  }

  async function handleDeleted(deletedIds = []) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of deletedIds) next.delete(id)
      return next
    })
    if (onTasksDeleted) await onTasksDeleted(deletedIds)
    else await onRefresh()
  }

  const allVisibleChecked = visibleDeletableTasks.length > 0 && visibleDeletableTasks.every((t) => selectedIds.has(t.id))

  return (
    <div ref={historyRef} className="hb-container hb-history">
      <div className="hb-page-head">
        <h1>我的蓝图</h1>
        <div className="hb-actions-row">
          {tasks.length > 0 && (
            <button
              type="button"
              className={`hb-btn${manageMode ? ' is-active-toggle' : ''}`}
              aria-pressed={manageMode}
              onClick={toggleManageMode}
            >
              {manageMode ? <IconX size={16} stroke={1.75} className="hb-icon" /> : <IconChecklist size={16} stroke={1.75} className="hb-icon" />}
              {manageMode ? '完成管理' : '批量管理'}
            </button>
          )}
          {bootstrap?.importAvailable && (
            <button
              type="button"
              className="hb-btn"
              disabled={importing || !bootstrap.importCount}
              title={bootstrap.defaultImportSource}
              onClick={handleImport}
            >
              <UploadIcon />
              {importing ? '正在导入…' : `导入历史蓝图（${bootstrap.importCount}）`}
            </button>
          )}
          <button
            type="button"
            className="hb-btn hb-btn-primary"
            onClick={() => (onStartCreate ? onStartCreate('direct') : onNavigate('new'))}
          >
            <PlusIcon />新建蓝图
          </button>
        </div>
      </div>

      {tasks.length > 0 && (
        <div className="hb-toolbar">
          <div className="hb-seg" role="group" aria-label="按类型筛选">
            {[
              ['all', '全部'],
              ['plan', '产品方案'],
              ['audit', '项目检查'],
              ...(allDeletableMocks.length > 0 ? [['mock', `离线演示 (${allDeletableMocks.length})`]] : []),
            ].map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={kindFilter === val}
                className={`hb-seg-btn ${kindFilter === val ? 'is-active' : ''}`}
                onClick={() => filterBy(val, query)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="hb-search">
            <SearchIcon />
            <input
              type="search"
              className="hb-input"
              value={query}
              onChange={(e) => filterBy(kindFilter, e.target.value)}
              placeholder="搜索标题或编号"
              aria-label="搜索蓝图标题或编号"
            />
          </div>
        </div>
      )}

      {manageMode && tasks.length > 0 && (
        <div className="hb-batch-bar" role="region" aria-label="批量管理操作栏">
          <div className="hb-batch-left">
            <button type="button" className="hb-btn hb-btn-sm" onClick={selectAllVisible} disabled={visibleDeletableTasks.length === 0}>
              {allVisibleChecked ? '取消全选' : `全选当前列表 (${visibleDeletableTasks.length})`}
            </button>
            {allDeletableMocks.length > 0 && (
              <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={selectAllMocks}>
                选中全部离线演示 ({allDeletableMocks.length})
              </button>
            )}
          </div>
          <div className="hb-batch-right">
            <span className="hb-meta-muted">已选 {selectedTasks.length} 项</span>
            <button
              type="button"
              className="hb-btn hb-btn-danger hb-btn-sm"
              disabled={selectedTasks.length === 0}
              onClick={() => setDeleteTarget({ batchTasks: selectedTasks })}
            >
              <IconTrash size={14} stroke={1.75} className="hb-icon" />批量删除{selectedTasks.length > 0 ? ` (${selectedTasks.length})` : ''}
            </button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="hb-empty">
          {tasks.length === 0 ? '还没有蓝图。点「新建蓝图」，写下想法或先看一份示例。' : (
            <>
              没有匹配的蓝图。
              <button className="hb-btn hb-btn-ghost" type="button" onClick={() => filterBy('all', '')}>
                清除筛选
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="hb-history-list">
          {filtered.map((group) => {
            const [latest, ...older] = group
            const oldMatch = !matches(latest)
            const shown = oldMatch ? older.filter(matches) : older
            const groupDeletable = group.filter((t) => !isRunningTask(t))
            const groupAllSelected = groupDeletable.length > 0 && groupDeletable.every((t) => selectedIds.has(t.id))
            return (
              <article key={latest.id} className="hb-card hb-history-group" aria-label={taskShortTitle(latest)}>
                <VersionRow
                  task={latest}
                  group={group}
                  latest={older.length > 0}
                  manageMode={manageMode}
                  checked={selectedIds.has(latest.id)}
                  onToggleSelect={toggleSelect}
                  onOpen={onOpenTask}
                  onRename={(t, g) => setRenameTarget({ task: t, group: g })}
                  onDelete={(t, g) => setDeleteTarget({ task: t, group: g })}
                />
                {older.length > 0 && (
                  <details key={String(oldMatch || manageMode)} className="hb-history-older" open={oldMatch || manageMode || undefined}>
                    <summary>
                      <ChevronDownIcon />
                      <span>{oldMatch ? '匹配的历史版本' : '历史版本'}（{shown.length}）</span>
                      {manageMode && groupDeletable.length > 1 && (
                        <button
                          type="button"
                          className="hb-btn hb-btn-ghost hb-btn-sm hb-group-select-btn"
                          onClick={(e) => {
                            e.preventDefault()
                            setSelectedIds((prev) => {
                              const next = new Set(prev)
                              for (const t of groupDeletable) {
                                if (groupAllSelected) next.delete(t.id)
                                else next.add(t.id)
                              }
                              return next
                            })
                          }}
                        >
                          {groupAllSelected ? '取消本组全选' : `全选本组 (${groupDeletable.length} 版)`}
                        </button>
                      )}
                    </summary>
                    <div className="hb-history-rows">
                      {shown.map((task) => (
                        <VersionRow
                          key={task.id}
                          task={task}
                          group={group}
                          latest={false}
                          manageMode={manageMode}
                          checked={selectedIds.has(task.id)}
                          onToggleSelect={toggleSelect}
                          onOpen={onOpenTask}
                          onRename={(t, g) => setRenameTarget({ task: t, group: g })}
                          onDelete={(t, g) => setDeleteTarget({ task: t, group: g })}
                        />
                      ))}
                    </div>
                  </details>
                )}
              </article>
            )
          })}
        </div>
      )}

      {bootstrap?.runsDir && (
        <details className="hb-local-path">
          <summary>本机保存位置</summary>
          <code>{bootstrap.runsDir}</code>
        </details>
      )}

      {renameTarget && (
        <RenameTaskDialog
          task={renameTarget.task}
          groupCount={renameTarget.group?.length || 1}
          onClose={() => setRenameTarget(null)}
          onRenamed={() => { onRefresh?.().catch(() => {}) }}
          onNotify={onNotify}
        />
      )}

      {deleteTarget && (
        <DeleteTaskDialog
          task={deleteTarget.task || null}
          groupTasks={deleteTarget.group || []}
          batchTasks={deleteTarget.batchTasks || null}
          storageScopeKey={storageScopeKey}
          onClose={() => setDeleteTarget(null)}
          onDeleted={handleDeleted}
          onNotify={onNotify}
        />
      )}
    </div>
  )
}
