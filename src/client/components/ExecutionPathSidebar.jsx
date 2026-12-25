import React, { useEffect, useMemo, useState } from 'react'
import {
  IconAlertTriangle,
  IconCheck,
  IconCpu,
  IconRefresh,
  IconSparkles,
  IconX,
} from '@tabler/icons-react'
import { formatDuration, processData } from '../process.js'
import { usePanelOverlay, useTopEscape } from './PanelOverlay.jsx'

const STATUS_LABEL = {
  planned: '待执行',
  running: '执行中',
  done: '已完成',
  skipped: '本次跳过',
  conditional: '按需触发',
  error: '执行失败',
  interrupted: '已暂停',
}

const DECISION_CLASS = {
  必选: 'is-mvp',
  二期: 'is-later',
  待确认: 'is-unknown',
  放弃: 'is-drop',
}

function fmtCompactDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = ms / 1000
  return s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`
}

function fmtTokensShort(budget) {
  if (!budget) return { text: '', title: '' }
  const total = (budget.input_tokens || 0) + (budget.output_tokens || 0)
  if (!total) return { text: '', title: '' }
  const k = total >= 1000 ? `${(total / 1000).toFixed(1)}k` : String(total)
  const cache = (budget.cache_read_tokens || 0) + (budget.cache_write_tokens || 0)
  return {
    text: `${k} tokens`,
    title: cache > 0 ? `总计 ${k} tokens（含缓存 ${(cache / 1000).toFixed(1)}k）` : `总计 ${k} tokens`,
  }
}

function computeSidebarTooltipStyle(rect, asideRect, rootRect) {
  // Position strictly within the plugin panel (.hb-root) so tooltip never crosses into DSH's own sidebar!
  const bounds = rootRect || { left: 0, top: 0, right: typeof window !== 'undefined' ? window.innerWidth : 1280, bottom: typeof window !== 'undefined' ? window.innerHeight : 840, width: 1280, height: 840 }
  const width = Math.min(292, Math.max(200, bounds.width - 24))
  const pad = 12
  const anchorLeft = asideRect ? asideRect.left : rect.left
  const availLeft = anchorLeft - bounds.left
  if (availLeft >= width + 20) {
    const left = Math.max(pad, anchorLeft - bounds.left - width - 12)
    const top = Math.max(12, Math.min(bounds.height - 190, rect.top - bounds.top + rect.height / 2 - 48))
    return { left: `${left}px`, top: `${top}px`, width: `${width}px` }
  }
  const relLeft = rect.left - bounds.left + rect.width / 2 - width / 2
  const left = Math.max(pad, Math.min(bounds.width - width - pad, relLeft))
  const relTop = rect.top - bounds.top
  const placeBelow = relTop < 190
  return placeBelow
    ? { left: `${left}px`, top: `${Math.min(bounds.height - 160, rect.bottom - bounds.top + 8)}px`, width: `${width}px` }
    : { left: `${left}px`, top: `${Math.max(12, relTop - 8)}px`, width: `${width}px`, transform: 'translateY(-100%)' }
}

function LiveTimer({ startedAt }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!startedAt) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [startedAt])
  if (!startedAt) return null
  return <span>{fmtCompactDuration(Math.max(0, now - startedAt))}</span>
}

function modeBadgeText(task) {
  if (!task) return '标准蓝图'
  if (task.mock) return '离线演示'
  if (task.kind === 'audit') return '项目检查'
  if ((task.revision || 1) > 1) return `深化改版 V${task.revision}`
  if (task.speed_mode === 'fast') return '快速初稿'
  if (task.speed_mode === 'deep') return '深度精审'
  return '标准蓝图'
}

export function ExecutionPathSidebar({
  task,
  allComponents = [],
  open = false,
  isOverlay = false,
  onClose,
  onOpenComponent,
  Portal,
}) {
  const [hovered, setHovered] = useState(null) // { kind: 'stage' | 'comp', id: string, style: object }
  const { rootRef, setTooltip } = usePanelOverlay()

  useTopEscape(Boolean(open && isOverlay), onClose)

  useEffect(() => {
    if (!open) setHovered(null)
  }, [open])

  const trace = Array.isArray(task?.trace) ? task.trace : []
  const { decisions } = useMemo(() => processData(task || {}), [task])
  const included = trace.filter((n) => n.included)
  const visibleTrace = trace.filter((n) => !(n.conditional && n.status === 'conditional'))
  const doneCount = included.filter((n) => n.status === 'done').length
  const isCompleted = task?.status === 'completed'
  const isLive = task?.status === 'running' || task?.status === 'stopping'
  const runningNode = isLive ? trace.find((n) => n.status === 'running') : null
  const pct = isCompleted ? 100 : (included.length ? Math.round((doneCount / included.length) * 100) : 0)

  const effectiveDecisions = useMemo(() => {
    const fromStage = task?.stageOutputs?.rules?.components
    if (Array.isArray(fromStage) && fromStage.length) return fromStage
    const fromResult = task?.result?.components
    if (Array.isArray(fromResult) && fromResult.length) return fromResult
    if (Array.isArray(task?.components) && task.components.length) return task.components
    return decisions
  }, [task?.stageOutputs?.rules?.components, task?.result?.components, task?.components, decisions])
  const decisionMap = useMemo(
    () => new Map((effectiveDecisions || []).map((d) => [d.id, d])),
    [effectiveDecisions],
  )
  const mvpCount = (effectiveDecisions || []).filter((d) => d.decision === '必选').length
  const budget = task?.budget || task?.result?.budget

  const showStageTip = (node, el) => {
    const rect = el.getBoundingClientRect()
    const asideRect = el.closest('.hb-e1-path-aside')?.getBoundingClientRect()
    const rootRect = rootRef?.current?.getBoundingClientRect()
    setHovered({ kind: 'stage', id: node.id, style: computeSidebarTooltipStyle(rect, asideRect, rootRect) })
  }

  const showCompTip = (comp, el) => {
    const rect = el.getBoundingClientRect()
    const asideRect = el.closest('.hb-e1-path-aside')?.getBoundingClientRect()
    const rootRect = rootRef?.current?.getBoundingClientRect()
    setHovered({ kind: 'comp', id: comp.id, style: computeSidebarTooltipStyle(rect, asideRect, rootRect) })
  }

  const clearTip = () => setHovered(null)

  const tip = useMemo(() => {
    if (!hovered || !open) return null
    if (hovered.kind === 'stage') {
      const node = trace.find((n) => n.id === hovered.id)
      if (!node) return null
      const effectiveStatus = !isLive && node.status === 'running'
        ? (task?.status === 'failed' ? 'error' : 'interrupted')
        : node.status
      const isSkipped = effectiveStatus === 'skipped' || !node.included
      const isCond = effectiveStatus === 'conditional'
      const desc = isSkipped
        ? (node.skipReason || '本次模式不涉及这一步，已自动跳过。')
        : isCond
          ? `${node.summary}（${node.skipReason}）`
          : (node.summary || node.detail || '执行该阶段推导与校验。')
      const meta = []
      if (node.detail && node.detail !== desc) meta.push(node.detail)
      if (Number.isFinite(node.durationMs)) meta.push(`用时 ${formatDuration(node.durationMs)}`)
      if (node.tokens?.input_tokens || node.tokens?.output_tokens) {
        const cache = (node.tokens.cache_read_tokens || 0) + (node.tokens.cache_write_tokens || 0)
        meta.push(`输入 ${node.tokens.input_tokens.toLocaleString()} · 输出 ${node.tokens.output_tokens.toLocaleString()}${cache ? ` · 缓存 ${cache.toLocaleString()}` : ''}`)
      }
      return {
        style: hovered.style,
        title: node.label || node.id,
        pill: node.cached ? '复用缓存' : (STATUS_LABEL[effectiveStatus] || effectiveStatus),
        status: effectiveStatus,
        desc,
        path: [node.folder, node.artifactPath].filter(Boolean).join(' → '),
        meta,
      }
    }
    if (hovered.kind === 'comp') {
      const comp = allComponents.find((c) => c.id === hovered.id)
      if (!comp) return null
      const dec = decisionMap.get(comp.id)
      return {
        style: hovered.style,
        title: `${comp.id} · ${comp.name}`,
        pill: dec ? dec.decision : '待选型',
        status: dec?.decision === '必选' ? 'done' : dec?.decision === '待确认' ? 'error' : 'planned',
        desc: dec ? `${comp.one_liner}。本次判定：${dec.reason}` : `${comp.one_liner}。将在组件选型步骤自动判定。`,
        path: `${comp.folder}/`,
        meta: onOpenComponent ? ['点击可查阅组件说明与参考代码'] : [],
      }
    }
    return null
  }, [hovered, open, trace, isLive, task?.status, allComponents, decisionMap, onOpenComponent])

  useEffect(() => {
    if (tip && open) {
      setTooltip(
        <div className="hb-e1-tooltip" style={tip.style} role="tooltip">
          <div className="hb-e1-tooltip-head">
            <strong>{tip.title}</strong>
            <span className={`hb-e1-pill is-${tip.status}`}>{tip.pill}</span>
          </div>
          <p className="hb-e1-tooltip-desc">{tip.desc}</p>
          {tip.path && <div className="hb-e1-tooltip-path">{tip.path}</div>}
          {tip.meta.length > 0 && (
            <div className="hb-e1-tooltip-meta">
              {tip.meta.map((m, i) => <span key={i}>{m}</span>)}
            </div>
          )}
        </div>
      )
    } else {
      setTooltip(null)
    }
    return () => setTooltip(null)
  }, [tip, open, setTooltip])

  return (
    <>
      {isOverlay && open && (
        <div
          className="hb-e1-scrim"
          aria-hidden="true"
          onClick={onClose}
        />
      )}
      <aside
        className={`hb-e1-path-aside ${open ? 'is-open' : 'is-closed'} ${isOverlay ? 'is-overlay' : 'is-docked'}`}
        aria-label="执行路径"
        aria-hidden={!open}
      >
        <div className="hb-e1-path-inner">
          {/* Header */}
          <header className="hb-e1-path-head">
            <div className="hb-e1-path-title-row">
              <div className="hb-e1-path-title">
                <span className={`hb-e1-path-spark ${isLive ? 'is-live' : ''}`}>
                  <IconSparkles size={14} stroke={1.75} className="hb-icon" />
                </span>
                <h2>执行路径</h2>
                <span className="hb-e1-mode-tag">{modeBadgeText(task)}</span>
              </div>
              <button
                type="button"
                className="hb-e1-icon-btn"
                aria-label="收起执行路径"
                title="收起执行路径"
                tabIndex={open ? 0 : -1}
                onClick={onClose}
              >
                <IconX size={16} stroke={1.75} className="hb-icon" />
              </button>
            </div>
            <div className="hb-e1-path-stats">
              <span>{isLive ? `执行中 ${doneCount}/${included.length || 0} 步` : `已完成 ${doneCount}/${included.length || 0} 步`}</span>
              {!isLive && !task?.mock && fmtTokensShort(budget).text && (
                <span className="hb-e1-path-tokens" title={fmtTokensShort(budget).title}>
                  <IconCpu size={14} stroke={1.75} className="hb-icon" />{fmtTokensShort(budget).text}
                </span>
              )}
            </div>
            <div className="hb-e1-path-bar" role="progressbar" aria-label="执行进度" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className={`hb-e1-path-bar-fill ${isLive ? 'is-live' : ''}`} style={{ width: `${pct}%` }} />
            </div>
          </header>

          {/* Clean Straight Vertical Timeline */}
          <div className="hb-e1-path-body" onScroll={clearTip}>
            {visibleTrace.length === 0 ? (
              <div className="hb-e1-path-empty">暂无执行步骤记录</div>
            ) : (
              <ol className="hb-e1-nodes" aria-label="执行步骤轨迹">
                {visibleTrace.map((node, idx) => {
                  const next = visibleTrace[idx + 1]
                  const isLast = idx === visibleTrace.length - 1
                  const isRunning = isLive && node.status === 'running'
                  const isDone = node.status === 'done'
                  const isSkipped = node.status === 'skipped' || !node.included
                  const isErr = node.status === 'error' || node.status === 'interrupted' || (!isLive && node.status === 'running')
                  const nextSkipped = next && (next.status === 'skipped' || !next.included)
                  const segLit = isDone && next && (next.status === 'done' || (isLive && next.status === 'running'))
                  const segGhost = isSkipped || nextSkipped
                  const stateCls = isSkipped ? 'skipped' : isRunning ? 'running' : isDone ? 'done' : isErr ? 'error' : 'planned'

                  return (
                    <li
                      key={node.id}
                      className={`hb-e1-step is-${stateCls}${isLast ? ' is-last' : ''}${segLit ? ' has-lit-line' : ''}${segGhost ? ' has-ghost-line' : ''}`}
                      aria-current={isRunning ? 'step' : undefined}
                    >
                      {/* Left straight vertical timeline spine & node */}
                      <div className="hb-e1-spine" aria-hidden="true">
                        <span className={`hb-e1-node-dot is-${stateCls}`}>
                          {isDone && (
                            node.cached
                              ? <IconRefresh size={12} stroke={2} className="hb-icon" />
                              : <IconCheck size={12} stroke={2} className="hb-icon" />
                          )}
                          {isRunning && <span className="hb-e1-node-core" />}
                          {isErr && <IconAlertTriangle size={12} stroke={2} className="hb-icon" />}
                          {stateCls === 'planned' && <span className="hb-e1-node-core is-muted" />}
                        </span>
                      </div>

                      {/* Right read-only step card */}
                      <div
                        className="hb-e1-step-card"
                        tabIndex={open ? 0 : -1}
                        role="note"
                        aria-label={`${node.label}：${STATUS_LABEL[node.status] || node.status}。${isSkipped ? node.skipReason : node.summary}`}
                        onMouseEnter={(e) => showStageTip(node, e.currentTarget)}
                        onMouseLeave={clearTip}
                        onFocus={(e) => showStageTip(node, e.currentTarget)}
                        onBlur={clearTip}
                      >
                        <div className="hb-e1-step-top">
                          <span className="hb-e1-step-name">{node.label}</span>
                          <span className="hb-e1-step-meta">
                            {isRunning ? <LiveTimer startedAt={node.startedAt} />
                              : node.cached ? '缓存'
                                : isSkipped ? '跳过'
                                  : isErr ? (node.status === 'error' ? '失败' : '暂停')
                                    : fmtCompactDuration(node.durationMs) || (node.status === 'planned' ? '待执行' : '')}
                          </span>
                        </div>
                        <div className="hb-e1-step-sub">
                          <code className="hb-e1-step-folder">{node.folder}</code>
                        </div>
                        {isRunning && (node.detail || node.summary) && (
                          <div className="hb-e1-step-live">{node.detail || node.summary}</div>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </div>

          {/* Bottom s01-s17 Capability Matrix */}
          {allComponents.length > 0 && (
            <footer className="hb-e1-path-matrix">
              <div className="hb-e1-matrix-head">
                <span>能力模块 <code>s01–s17</code></span>
                <small>{decisionMap.size > 0 ? `本版必选 ${mvpCount} 项` : '等待选型'}</small>
              </div>
              <div className="hb-e1-matrix-pills">
                {allComponents.map((comp) => {
                  const dec = decisionMap.get(comp.id)
                  const cls = dec ? (DECISION_CLASS[dec.decision] || 'is-drop') : 'is-pending'
                  return (
                    <button
                      key={comp.id}
                      type="button"
                      tabIndex={open ? 0 : -1}
                      className={`hb-e1-cap-pill ${cls}`}
                      aria-label={`${comp.id} ${comp.name}${dec ? `（${dec.decision}）` : ''}`}
                      onClick={() => onOpenComponent?.(comp.id)}
                      onMouseEnter={(e) => showCompTip(comp, e.currentTarget)}
                      onMouseLeave={clearTip}
                      onFocus={(e) => showCompTip(comp, e.currentTarget)}
                      onBlur={clearTip}
                    >
                      {comp.id}
                    </button>
                  )
                })}
              </div>
            </footer>
          )}
        </div>
      </aside>
    </>
  )
}
