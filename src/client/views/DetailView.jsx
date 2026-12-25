import React, { useEffect, useMemo, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import {
  IconArrowRight,
  IconCheck,
  IconChevronRight,
  IconDots,
  IconFileDescription,
  IconFileDiff,
  IconFiles,
  IconFolderCode,
  IconLayoutSidebarLeftExpand,
  IconMessageQuestion,
  IconPackage,
  IconPencil,
  IconPlayerPlay,
  IconSparkles,
  IconTimeline,
  IconTrash,
} from '@tabler/icons-react'
import { useMotionEffect } from '../motion.js'
import {
  apiGet,
  apiPost,
  apiText,
  appDisplayName,
  artifactUrl,
  buildHandoffPrompt,
  handoffToSession,
  listOpenApps,
  openPathInApp,
  subscribeEvents,
} from '../api.js'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChatIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  ExternalIcon,
  PlayIcon,
  SparkIcon,
  StopIcon,
} from '../components/Icons.jsx'
import { Markdown } from '../components/Markdown.jsx'
import { DecisionPanel } from '../components/DecisionPanel.jsx'
import { DeliverablesSheet } from '../components/DeliverablesSheet.jsx'
import { ExecutionPathSidebar } from '../components/ExecutionPathSidebar.jsx'
import { OutputSummary, OutputView, ProcessView } from '../components/ProcessView.jsx'
import { PlaygroundPanel } from '../components/PlaygroundPanel.jsx'
import { outputCount } from '../process.js'
import { SheetDialog } from '../components/LiveSample.jsx'
import { RevisionSheet } from '../components/RevisionSheet.jsx'
import { classifyQuestions, readPlayFeedback, savePlayFeedback } from '../decisions.js'
import { useTopEscape } from '../components/PanelOverlay.jsx'
import { DeleteTaskDialog, RenameTaskDialog } from '../components/TaskDialogs.jsx'
import { TaskOverview } from '../components/TaskOverview.jsx'

const STATUS_TEXT = {
  running: '生成中',
  stopping: '正在停止',
  completed: '已完成',
  failed: '运行失败',
  stopped: '已停止',
  interrupted: '已中断',
}

const TERMINAL_STATUS = new Set(['completed', 'failed', 'stopped', 'interrupted'])

function fmtDateTime(ts) {
  if (!ts) return ''
  return new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

function resolveInitialNav(section) {
  if (section === 'questions' || section === 'refine') return { stage: 'refine', fileTab: 'report' }
  if (section === 'play') return { stage: 'play', fileTab: 'report' }
  if (['report', 'arch', 'compare', 'outputs', 'process', 'prd'].includes(section)) {
    return { stage: 'files', fileTab: section }
  }
  return { stage: 'blueprint', fileTab: 'report' }
}

function LayerDiagram({ result }) {
  const root = useRef(null)
  useMotionEffect(root, (_, node) => {
    animate(node.querySelectorAll(':scope > div'), { opacity: [0, 1], y: [6, 0], delay: stagger(40), duration: 220, ease: 'out(3)' })
  }, [])
  const tools = Array.isArray(result?.design?.tool_list) ? result.design.tool_list : []
  const layerMatches = (layer, pat) => pat.test(String(layer || ''))
  const layer5Tools = tools.filter((t) => layerMatches(t.layer, /⑤|\b5\b|能力集成/)).map((t) => t.name)
  const layer6Tools = tools.filter((t) => layerMatches(t.layer, /⑥|\b6\b|数据层/)).map((t) => t.name)
  const chosen = (result?.components || []).filter((c) => c.decision === '必选').map((c) => `${c.id} ${c.name}`).join(' · ')
  const rows = [
    ['01', '交互层', 'CLI / Web / App · 具体入口按需求确认'],
    ['02', '产品层', '会话管理 · 请求路由 · 业务逻辑'],
    ['03', 'Agent 执行层', chosen || 's01 智能体循环 · s02 工具系统'],
    ['04', '模型层', '主模型 · 备用路由 · 成本控制（由 DSH 提供）'],
    ['05', '能力集成层', layer5Tools.join(' · ') || '领域工具'],
    ['06', '数据层', layer6Tools.join(' · ') || '会话历史 · 运行记录 · 日志指标'],
    ['07', '基础设施层', result?.design?.tech_stack_and_deployment || '部署形态待确认'],
  ]
  return (
    <div ref={root} className="hb-layers">
      <p className="hb-meta-muted" style={{ margin: '0 0 8px' }}>依据本次方案的组件选型与工具清单由代码自动生成。详细约束以「完整方案原文」为准。</p>
      {rows.map(([num, name, desc]) => (
        <div key={num} className="hb-layer-row">
          <span className="hb-layer-num">{num}</span>
          <div>
            <h3>{name}</h3>
            <p>{desc}</p>
          </div>
        </div>
      ))}
    </div>
  )
}

function GapOverview({ result, onOpenComponent }) {
  const gaps = result?.gaps || []
  const priClass = (p) => (p === 'P0' ? 'is-p0' : p === 'P1' ? 'is-p1' : p === 'P2' ? 'is-p2' : '')
  if (!gaps.length) return null
  return (
    <div className="hb-gaps">
      {gaps.map((g) => (
        <div key={g.id} className="hb-gap-row">
          <span className={`hb-gap-pri ${priClass(g.priority)}`}>{g.priority}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <h3>{g.id} {g.name} · {g.verdict}</h3>
              <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={() => onOpenComponent?.(g.id)}>
                <span>看能力</span><ExternalIcon size={14} />
              </button>
            </div>
            <p>{g.reason}</p>
            <div className="hb-gap-ev">{g.evidence?.length ? g.evidence.join('  /  ') : '未扫描到可引用的代码证据'}</div>
          </div>
        </div>
      ))}
    </div>
  )
}

export function DetailView(props) {
  return <TaskDetail key={props.taskId} {...props} />
}

function TaskDetail({
  ctx,
  taskId,
  initialTask,
  initialSection,
  allComponents,
  storageScopeKey = 'local',
  shellWidth = 1280,
  isNarrow = false,
  leftOpen = true,
  leftOpenIntentSeq = 0,
  onToggleLeft,
  onCloseLeft,
  onBack,
  backLabel = '返回我的蓝图',
  onOpenTask,
  onOpenComponent,
  onPlanFromPrd,
  onRefreshList,
  onTasksDeleted,
  onNotify,
  Portal,
}) {
  const initNav = resolveInitialNav(initialSection)
  const [task, setTask] = useState(initialTask)
  const [handoff, setHandoff] = useState(false)
  const [delivOpen, setDelivOpen] = useState(false)
  const [handoffNote, setHandoffNote] = useState('')
  const [stage, setStage] = useState(initNav.stage) // blueprint | refine | play | files
  const [fileTab, setFileTab] = useState(initNav.fileTab) // report | arch | compare | outputs | process | prd
  const [runningTab, setRunningTab] = useState(initialSection === 'process' ? 'process' : 'status') // status | process
  const [focusKey, setFocusKey] = useState(() => ({ id: null }))
  const [playFeedback, setPlayFeedback] = useState(() => readPlayFeedback({ id: taskId }, undefined, storageScopeKey))
  const [versionOpen, setVersionOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [doc, setDoc] = useState(null)
  const [busyAction, setBusyAction] = useState('')
  const [openApps, setOpenApps] = useState([])
  const [openMenu, setOpenMenu] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [resumeCalls, setResumeCalls] = useState(24)
  const [resumeTokens, setResumeTokens] = useState(600000)

  // Right collapsible Execution Path Sidebar state:
  // Auto-open while running/stopping; default collapsed (0px) when completed.
  const initialIsLive = initialTask?.status === 'running' || initialTask?.status === 'stopping'
  const [pathOpen, setPathOpen] = useState(initialIsLive)
  const userToggledPathRef = useRef(false)
  const scrollRef = useRef(null)
  const processSectionRef = useRef(null)
  const outputsSectionRef = useRef(null)
  const stepperRef = useRef(null)
  const prevStatusRef = useRef(null)
  const stateVersionRef = useRef(-1)
  const openMenuRef = useRef(null)
  const prevLeftIntentRef = useRef(leftOpenIntentSeq)

  useTopEscape(openMenu, () => setOpenMenu(false))

  // Sync persisted playFeedback when taskId or hosted storageScopeKey changes
  useEffect(() => {
    setPlayFeedback(readPlayFeedback({ id: taskId }, undefined, storageScopeKey))
  }, [taskId, storageScopeKey])

  const updatePlayFeedback = (next) => {
    const clean = Array.isArray(next) ? next : []
    setPlayFeedback(clean)
    savePlayFeedback({ id: taskId }, clean, undefined, storageScopeKey)
  }

  // Sync resume budget defaults when task loads
  useEffect(() => {
    if (!task) return
    const curCalls = Number(task.max_calls) || 16
    const curTokens = Number(task.max_tokens) || 400000
    setResumeCalls(Math.min(100, Math.max(curCalls + 8, 24)))
    setResumeTokens(Math.min(2000000, Math.max(curTokens + 200000, 600000)))
  }, [task?.id, task?.max_calls, task?.max_tokens])

  useEffect(() => {
    listOpenApps().then(setOpenApps)
  }, [])

  useEffect(() => {
    const onDocClick = (e) => {
      if (openMenuRef.current && !openMenuRef.current.contains(e.target)) setOpenMenu(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  // Strict monotonic snapshot acceptance across ALL responses (SSE, poll, AND actions) so late action responses never overwrite SSE terminal states
  const applyTaskSnapshot = (incoming) => {
    if (!incoming) return false
    const inVer = Number.isFinite(incoming.stateVersion) ? incoming.stateVersion : -1
    const curVer = stateVersionRef.current
    if (inVer >= 0 && curVer >= 0 && inVer < curVer) return false
    if (TERMINAL_STATUS.has(prevStatusRef.current) && (incoming.status === 'running' || incoming.status === 'stopping')) {
      if (!(inVer > curVer)) return false
    }
    if (inVer >= curVer) stateVersionRef.current = inVer
    setTask(incoming)
    setError('')
    return true
  }

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    prevStatusRef.current = null
    stateVersionRef.current = -1
    userToggledPathRef.current = false

    apiGet(`/tasks/${encodeURIComponent(taskId)}`)
      .then((res) => {
        if (!active) return
        if (!applyTaskSnapshot(res)) return
        prevStatusRef.current = res.status
        const live = res.status === 'running' || res.status === 'stopping'
        if (!userToggledPathRef.current) {
          if (live) openPathSidebar(false)
          else setPathOpen(false)
        }
      })
      .catch((err) => { if (active && !prevStatusRef.current) setError(err.message) })
      .finally(() => { if (active) setLoading(false) })

    const unsub = subscribeEvents({
      taskId,
      onEvent: (ev) => {
        if (!active) return
        if (ev.type === 'task:deleted' && ev.taskId === taskId) {
          setError('这份蓝图版本已被删除。')
          setTask(null)
          onRefreshList?.().catch(() => {})
          return
        }
        if (ev.type === 'task:update' && ev.taskId === taskId && ev.task) {
          const prev = prevStatusRef.current
          if (!applyTaskSnapshot(ev.task)) return
          prevStatusRef.current = ev.task.status
          if (prev && prev !== ev.task.status) {
            onRefreshList?.().catch((err) => onNotify(err.message, true))
            if (ev.task.status === 'completed') {
              setPathOpen(false)
              setStage('blueprint')
              onNotify(ev.task.kind === 'audit' ? '项目体检报告已生成。' : '产品蓝图已生成，可以开始审阅与拍板。')
            } else if (ev.task.status === 'running') {
              openPathSidebar(false)
            }
          }
        }
      },
    })

    return () => {
      active = false
      unsub()
    }
  }, [taskId, onNotify, onRefreshList])

  // Unified opener so EVERY entry path (initial live load, SSE live transition, resume, manual toggle)
  // obeys medium-width (880–1159px) mutual exclusion with the left rail and never squeezes the center canvas.
  const openPathSidebar = (userTriggered = false) => {
    if (userTriggered) userToggledPathRef.current = true
    if (!isNarrow && shellWidth < 1160 && leftOpen) {
      onCloseLeft?.()
    }
    setPathOpen(true)
  }

  const prevShellWidthRef = useRef(shellWidth)
  useEffect(() => {
    const userOpenedLeft = leftOpenIntentSeq !== prevLeftIntentRef.current
    prevLeftIntentRef.current = leftOpenIntentSeq
    const prevW = prevShellWidthRef.current
    prevShellWidthRef.current = shellWidth
    if (isNarrow || shellWidth >= 1160) return
    if (userOpenedLeft && pathOpen) {
      userToggledPathRef.current = true
      setPathOpen(false)
      return
    }
    if (prevW >= 1160 && leftOpen && pathOpen) {
      onCloseLeft?.()
    }
  }, [leftOpenIntentSeq, shellWidth, isNarrow, leftOpen, pathOpen, onCloseLeft])

  // Keep active step tab visible inside horizontal scroll on narrow panels or width changes
  useEffect(() => {
    const activeTab = stepperRef.current?.querySelector('[aria-selected="true"]')
    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      activeTab.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    }
  }, [stage, shellWidth, pathOpen])

  const togglePathSidebar = () => {
    if (pathOpen) {
      userToggledPathRef.current = true
      setPathOpen(false)
    } else {
      openPathSidebar(true)
    }
  }

  const reportFile = task?.files?.includes('方案.md')
    ? '方案.md'
    : task?.files?.includes('差距报告.md')
      ? '差距报告.md'
      : null
  const isCompleted = task?.status === 'completed'
  const isRunning = task?.status === 'running' || task?.status === 'stopping'
  const isAudit = task?.kind === 'audit'
  const result = task?.result || {}

  function goStage(nextStage, opts = {}) {
    if (!isCompleted && (nextStage === 'outputs' || nextStage === 'process')) {
      setRunningTab('process')
      const targetRef = nextStage === 'outputs' ? outputsSectionRef : processSectionRef
      requestAnimationFrame(() => {
        targetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
      return
    }
    if (nextStage === 'overview') nextStage = 'blueprint'
    if (nextStage === 'questions') nextStage = 'refine'
    if (['report', 'arch', 'compare', 'outputs', 'process', 'prd'].includes(nextStage)) {
      setFileTab(nextStage)
      setStage('files')
      scrollRef.current?.scrollTo(0, 0)
      return
    }
    setStage(nextStage)
    if (nextStage === 'refine') {
      setFocusKey({ id: opts.questionId || null })
    }
    if (opts.fileTab) setFileTab(opts.fileTab)
    scrollRef.current?.scrollTo(0, 0)
  }

  const filesCount = task ? outputCount(task) : 0
  const groupVersions = Array.isArray(task?.groupVersions) ? task.groupVersions : []
  const completedSiblings = groupVersions.filter((v) => v.id !== task?.id && v.status === 'completed')
  const parentExists = Boolean(task?.parent_id && groupVersions.some((v) => v.id === task.parent_id))
  const hasCompare = isCompleted && completedSiblings.length > 0
  const canPlay = isCompleted && !isAudit && Boolean(result?.design?.system_prompt)
  const isPlayStage = Boolean(task && isCompleted && stage === 'play' && canPlay)
  const hasInferredPrd = Boolean(task?.files?.includes('本该有的PRD.md'))

  const fileSubTabs = [
    ...(reportFile ? [['report', isAudit ? '差距报告原文' : '完整方案原文', IconFileDescription]] : []),
    ...(!isAudit && isCompleted ? [['arch', '七层技术架构', IconFolderCode]] : []),
    ...(hasInferredPrd ? [['prd', '反推的需求文档', IconSparkles]] : []),
    ...(hasCompare ? [['compare', '版本对比', IconFileDiff]] : []),
    ['outputs', `产出文件 (${filesCount})`, IconFiles],
    ['process', '执行日志与用量', IconTimeline],
  ]

  const activeFileTab = fileSubTabs.some(([k]) => k === fileTab) ? fileTab : (fileSubTabs[0]?.[0] || 'outputs')
  const activeFile = stage === 'files'
    ? (activeFileTab === 'prd' ? '本该有的PRD.md' : activeFileTab === 'report' ? reportFile : null)
    : null
  const docText = doc?.file === activeFile ? doc?.text : ''
  const docError = doc?.file === activeFile ? doc?.error : null

  useEffect(() => {
    if (!activeFile) return undefined
    let active = true
    apiText(artifactUrl(taskId, activeFile))
      .then((text) => { if (active) setDoc({ file: activeFile, text }) })
      .catch((err) => { if (active) setDoc({ file: activeFile, error: err.message }) })
    return () => { active = false }
  }, [taskId, isCompleted, activeFile])

  const runAction = async (action, payload = {}) => {
    if (!task || busyAction) return
    setBusyAction(action)
    try {
      const updated = await apiPost(`/tasks/${encodeURIComponent(task.id)}/${action}`, payload)
      if (applyTaskSnapshot(updated)) {
        prevStatusRef.current = updated.status
        if (updated.status === 'running') openPathSidebar(false)
      }
      onRefreshList?.().catch((err) => onNotify(err.message, true))
    } catch (err) {
      onNotify(err.message, true)
    } finally {
      setBusyAction('')
    }
  }

  const handleOpenInApp = async (appId) => {
    setOpenMenu(false)
    if (!task?.path) return
    try {
      await openPathInApp(appId, task.path)
    } catch (err) {
      try {
        await navigator.clipboard.writeText(task.path)
        onNotify(`${err.message}（已复制路径）`, true)
      } catch { onNotify(err.message, true) }
    }
  }

  const handleHandoff = async () => {
    if (!task) return
    try {
      const res = await handoffToSession(ctx, task)
      if (!res.prefilled && !res.copied) {
        setHandoffNote(res.opened ? '已打开新对话。自动填入和复制未成功，请手动复制下方文字。' : '未能打开对话或复制，请手动复制下方文字。')
        return
      }
      setHandoff(false)
      if (res.prefilled) onNotify('已在新对话填入交接内容，请确认后发送。')
      else if (res.opened) onNotify('已新建 DSH 对话，交接指令已复制到剪贴板，粘贴即可发送。')
      else onNotify('交接指令已复制到剪贴板，请切换到 DSH 对话粘贴发送。')
    } catch (err) {
      setHandoffNote(err.message || '未能切换对话，请重试。')
    }
  }

  const handleCopyDoc = async () => {
    if (!docText) return
    try {
      await navigator.clipboard.writeText(docText)
      onNotify('文档已复制。')
    } catch {
      onNotify('复制失败。', true)
    }
  }

  const copyPath = async () => {
    if (!task?.path) return
    try {
      await navigator.clipboard.writeText(task.path)
      onNotify('已复制保存路径。')
    } catch {
      onNotify('复制失败。', true)
    }
  }

  // Canonical business pending question count (unified with DecisionPanel, HistoryView, and DeliverablesSheet)
  const { userQuestions } = useMemo(() => classifyQuestions(task), [task])
  const userQuestionCount = userQuestions.length

  // Trace progress pill counts (unified with ExecutionPathSidebar)
  const trace = Array.isArray(task?.trace) ? task.trace : []
  const includedSteps = trace.filter((n) => n.included)
  const doneSteps = includedSteps.filter((n) => n.status === 'done').length
  const totalSteps = includedSteps.length
  const runningStep = isRunning ? trace.find((n) => n.status === 'running') : null

  const primaryApp = openApps[0] || null
  const revision = task?.revision || 1
  const versionSuffix = ` · 第${revision}版`
  const heading = task
    ? (revision > 1 && task.title?.endsWith(versionSuffix) ? task.title.slice(0, -versionSuffix.length) : task.title)
    : '正在读取…'
  const hasResult = Object.keys(result).length > 0
  const canRefine = Boolean(task && hasResult && (isAudit ? Boolean(task.project || task.files?.includes('inventory.json')) : task.files?.includes('input.md')))
  const outputReady = isCompleted && Boolean(reportFile)
  const completedLabel = !outputReady ? '报告缺失' : isAudit ? '体检完成' : '方案已生成'
  const hasDesignCheckErrors = !task?.mock && Array.isArray(result.design_check?.errors) && result.design_check.errors.length > 0
  const reviewLabel = task?.mock ? '离线演示 · 未做真实评审'
    : result.review?.skipped ? (hasDesignCheckErrors ? '快速初稿 · 有自检风险' : '快速初稿 · 已自检')
      : result.review?.ok === false ? '有待核实意见'
        : hasDesignCheckErrors ? '有自检风险'
          : result.review?.ok === true ? '审稿通过' : ''
  const statusBadgeCls = !isCompleted
    ? `is-${task?.status || 'muted'}`
    : !outputReady
      ? 'is-warn'
      : task?.mock
        ? 'is-muted'
        : result.review?.skipped
          ? (hasDesignCheckErrors ? 'is-warn' : 'is-completed')
          : (result.review?.ok === false || hasDesignCheckErrors)
            ? 'is-warn'
            : 'is-completed'
  const budgetExhausted = Boolean(!isCompleted && !isRunning && task?.resumable && /预算|上限|budget/i.test(task?.error || ''))

  const combinedExtraNotes = playFeedback.join('\n\n')
  const shared = { task, allComponents, storageScopeKey, Portal, onOpenComponent, onOpenTab: (k, id) => goStage(k, { questionId: id }), onNotify }

  // Guided primary steps (replaces 7 messy flat tabs)
  const primarySteps = isAudit
    ? [
        { id: 'blueprint', num: '01', label: '体检结论', badge: null },
        { id: 'refine', num: '02', label: '补充重查', badge: userQuestionCount || null },
        { id: 'files', num: '03', label: '完整资料', badge: filesCount || null },
      ]
    : [
        { id: 'blueprint', num: '01', label: '看蓝图', badge: null },
        { id: 'refine', num: '02', label: '拍板与修订', badge: userQuestionCount || (playFeedback.length ? `+${playFeedback.length}` : null) },
        ...(canPlay ? [{ id: 'play', num: '03', label: '沙盒试玩', badge: playFeedback.length || null }] : []),
        { id: 'files', num: canPlay ? '04' : '03', label: '完整资料', badge: null },
      ]

  const onStepperKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const idx = primarySteps.findIndex((s) => s.id === stage)
    if (idx < 0) return
    e.preventDefault()
    const nextIdx = e.key === 'ArrowRight'
      ? (idx + 1) % primarySteps.length
      : (idx - 1 + primarySteps.length) % primarySteps.length
    goStage(primarySteps[nextIdx].id)
  }

  return (
    <div className="hb-e1-detail-shell">
      {/* Sticky Minimalist Topbar */}
      <header className="hb-topbar hb-e1-detail-topbar">
        <div className="hb-topbar-left">
          {(!leftOpen || isNarrow) && (
            <button
              type="button"
              className="hb-e1-icon-btn"
              aria-label="展开导航栏"
              title="展开导航栏"
              onClick={onToggleLeft}
            >
              <IconLayoutSidebarLeftExpand size={16} stroke={1.75} className="hb-icon" />
            </button>
          )}
          <div className="hb-e1-topbar-title">
            <span className="hb-e1-topbar-name" title={heading}>{heading}</span>
            {task && (
              <>
                <span className="hb-e1-topbar-sep" aria-hidden="true">/</span>
                <button
                  type="button"
                  className="hb-e1-ver-pill"
                  onClick={() => setVersionOpen(true)}
                  title="查看历史版本与对比"
                >
                  V{revision}
                  <ChevronDownIcon size={14} />
                </button>
              </>
            )}
          </div>
        </div>

        <div className="hb-topbar-right">
          {task && (
            <button
              type="button"
              className={`hb-e1-path-toggle ${pathOpen ? 'is-active' : ''} ${isRunning ? 'is-live' : ''}`}
              aria-expanded={pathOpen}
              onClick={togglePathSidebar}
              title={pathOpen ? '收起右侧执行路径栏' : '展开查看执行路径'}
            >
              <span className={`hb-e1-toggle-spark ${isRunning ? 'is-spin' : ''}`}>
                <IconSparkles size={14} stroke={1.75} className="hb-icon" />
              </span>
              <span className="hb-e1-toggle-label">执行路径</span>
              {totalSteps > 0 && (
                <span className="hb-e1-toggle-count">{`${doneSteps}/${totalSteps}`}</span>
              )}
              <ChevronDownIcon size={14} />
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              className="hb-btn hb-btn-danger hb-btn-sm"
              disabled={task?.status === 'stopping' || busyAction === 'stop'}
              onClick={() => runAction('stop')}
            >
              <StopIcon />{task?.status === 'stopping' ? '停止中…' : '停止'}
            </button>
          )}
          {task && !isCompleted && !isRunning && task.resumable && (
            <button
              type="button"
              className="hb-btn hb-btn-primary hb-btn-sm"
              disabled={!!busyAction}
              onClick={() => runAction('resume', budgetExhausted ? { max_calls: Number(resumeCalls), max_tokens: Number(resumeTokens) } : {})}
            >
              <PlayIcon />{budgetExhausted ? '提高预算继续' : '从断点继续'}
            </button>
          )}
          {outputReady && (
            !isAudit ? (
              <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={() => setDelivOpen(true)}>
                <IconPackage size={14} stroke={1.75} className="hb-icon" />导出交付包
              </button>
            ) : (
              <a className="hb-btn hb-btn-primary hb-btn-sm" href={artifactUrl(task.id, reportFile, true)} download={reportFile}>
                <DownloadIcon />下载报告
              </a>
            )
          )}

          {task && (
            <div className="hb-model-wrap" ref={openMenuRef}>
              <button
                type="button"
                className="hb-e1-icon-btn"
                title="更多操作"
                aria-label="更多操作"
                aria-expanded={openMenu}
                onClick={() => setOpenMenu((v) => !v)}
              >
                <IconDots size={16} stroke={1.75} className="hb-icon" />
              </button>
              {openMenu && (
                <div className="hb-menu" role="menu">
                  {outputReady && (
                    <button type="button" className="hb-menu-item" onClick={() => { setOpenMenu(false); setHandoffNote(''); setHandoff(true) }}>
                      <span className="hb-menu-label"><ChatIcon size={14} />在 DSH 对话中继续开发</span>
                    </button>
                  )}
                  <button type="button" className="hb-menu-item" onClick={() => { setOpenMenu(false); setVersionOpen(true) }}>
                    版本记录
                  </button>
                  {task.path && primaryApp && openApps.map((app) => (
                    <button key={app} type="button" className="hb-menu-item" onClick={() => handleOpenInApp(app)}>
                      <span className="hb-menu-label"><ExternalIcon size={14} />用 {appDisplayName(app)} 打开目录</span>
                    </button>
                  ))}
                  {task.path && (
                    <button type="button" className="hb-menu-item" onClick={() => { setOpenMenu(false); copyPath() }}>
                      <span className="hb-menu-label"><CopyIcon size={14} />复制本地路径</span>
                    </button>
                  )}
                  <div className="hb-menu-sep" />
                  <button
                    type="button"
                    className="hb-menu-item"
                    disabled={isRunning}
                    title={isRunning ? '运行中任务请先停止' : undefined}
                    onClick={() => { setOpenMenu(false); setRenameOpen(true) }}
                  >
                    <span className="hb-menu-label"><IconPencil size={14} stroke={1.75} className="hb-icon" />重命名蓝图</span>
                  </button>
                  <button
                    type="button"
                    className="hb-menu-item is-danger"
                    disabled={isRunning}
                    title={isRunning ? '运行中任务请先停止' : undefined}
                    onClick={() => { setOpenMenu(false); setDeleteOpen(true) }}
                  >
                    <span className="hb-menu-label"><IconTrash size={14} stroke={1.75} className="hb-icon" />删除蓝图…</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Body: Center Document Canvas + Right Collapsible Execution Path Sidebar */}
      <div className="hb-e1-detail-body">
        <main ref={scrollRef} className="hb-scroll" data-view="task" data-stage={isPlayStage ? 'play' : stage}>
          {loading && !task ? (
            <div className="hb-e1-doc-canvas"><div className="hb-empty">正在读取蓝图…</div></div>
          ) : error || !task ? (
            <div className="hb-e1-doc-canvas">
              <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={onBack}><ArrowLeftIcon />{backLabel}</button>
              <div className="hb-banner is-err" style={{ marginTop: 14 }}>{error || '任务不存在。'}</div>
            </div>
          ) : (
            <div className={`hb-e1-doc-canvas hb-detail${isPlayStage ? ' is-play-stage' : ''}`}>
              {/* Document Title & Meta */}
              <div className={`hb-e1-doc-head${isPlayStage ? ' is-compact' : ''}`}>
                <div className="hb-e1-doc-title-row">
                  <h1>{heading}</h1>
                  <span className={`hb-badge ${statusBadgeCls}`}>
                    V{revision} · {isCompleted ? (reviewLabel || completedLabel) : (STATUS_TEXT[task.status] || task.status)}
                  </span>
                </div>
                <div className="hb-task-meta">
                  <span className="hb-task-meta-item">{isAudit ? '已有项目体检' : '产品蓝图'}</span>
                  {task.mock && <span className="hb-task-meta-item">离线演示</span>}
                  {task.created && <span className="hb-task-meta-item">{fmtDateTime(task.created)}</span>}
                  {hasCompare && (
                    <button type="button" className="hb-e1-meta-link" onClick={() => goStage('compare')}>
                      对比历史版本改动
                    </button>
                  )}
                </div>
              </div>

              {task.error && task.status !== 'stopped' && (
                <div className="hb-banner is-err" role="alert">{task.error}</div>
              )}
              {budgetExhausted && (
                <div className="hb-resume-budget-box" role="region" aria-label="调整续跑预算">
                  <label>
                    新调用上限
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={resumeCalls}
                      onChange={(e) => setResumeCalls(e.target.value)}
                    />
                  </label>
                  <label>
                    新 Token 上限
                    <input
                      type="number"
                      min={1000}
                      max={2000000}
                      step={50000}
                      value={resumeTokens}
                      onChange={(e) => setResumeTokens(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="hb-btn hb-btn-primary hb-btn-sm"
                    disabled={!!busyAction}
                    onClick={() => runAction('resume', { max_calls: Number(resumeCalls), max_tokens: Number(resumeTokens) })}
                  >
                    <PlayIcon />提高预算并续跑
                  </button>
                </div>
              )}
              {isCompleted && !reportFile && (
                <div className="hb-banner is-warn">未找到报告文件，请检查保存目录。</div>
              )}

              {/* === RUNNING / INCOMPLETE MODE: Calm 2-view status === */}
              {!isCompleted && (
                <>
                  <div className="hb-stepper-bar is-compact" role="tablist" aria-label="执行视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={runningTab === 'status'}
                      className={`hb-step-tab ${runningTab === 'status' ? 'is-active' : ''}`}
                      onClick={() => setRunningTab('status')}
                    >
                      <span className="hb-step-num">01</span>
                      <span>实时进度</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={runningTab === 'process'}
                      className={`hb-step-tab ${runningTab === 'process' ? 'is-active' : ''}`}
                      onClick={() => setRunningTab('process')}
                    >
                      <span className="hb-step-num">02</span>
                      <span>详细日志与文件</span>
                      {filesCount > 0 && <span className="hb-step-badge">{filesCount}</span>}
                    </button>
                  </div>

                  {runningTab === 'status' ? (
                    <section className="hb-e1-running-card">
                      <div className="hb-e1-running-head">
                        <span className={`hb-e1-running-orb ${isRunning ? 'is-live' : ''}`}>
                          <IconSparkles size={20} stroke={1.75} className="hb-icon" />
                        </span>
                        <div>
                          <h2>
                            {isRunning
                              ? (runningStep
                                  ? `正在执行：${runningStep.label}`
                                  : doneSteps > 0
                                    ? '主步骤已完成，正在收尾交付…'
                                    : '正在启动蓝图推导…')
                              : task.status === 'failed'
                                ? '生成遇到问题，已完成步骤已自动保留'
                                : '任务已暂停，可随时从断点继续'}
                          </h2>
                          <p>
                            {isRunning
                              ? (runningStep?.detail || runningStep?.summary || (doneSteps > 0
                                  ? '方案内容已生成，正在写入最终文件并切入蓝图视图。'
                                  : '右侧「执行路径」侧边栏正在实时点亮每一步，完成后会自动收起并切入蓝图方案。'))
                              : '点击右上角「执行路径」可回看各阶段状态，或点击「从断点继续」复用已完成步骤。'}
                          </p>
                        </div>
                      </div>
                      <div className="hb-e1-running-actions">
                        <button type="button" className="hb-btn hb-btn-sm" onClick={togglePathSidebar}>
                          <IconSparkles size={14} stroke={1.75} className="hb-icon" />{pathOpen ? '收起右侧路径' : '展开右侧执行路径'}
                        </button>
                        <button type="button" className="hb-task-link" onClick={() => setRunningTab('process')}>
                          查看详细日志与已产出文件 <IconChevronRight size={14} stroke={1.75} className="hb-icon" />
                        </button>
                      </div>
                      <OutputSummary task={task} onOpenTab={() => goStage('outputs')} />
                    </section>
                  ) : (
                    <div className="hb-running-logs">
                      <div ref={processSectionRef}>
                        <ProcessView {...shared} />
                      </div>
                      <div ref={outputsSectionRef}>
                        <OutputView {...shared} />
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* === COMPLETED MODE: Clear 4-Step Guided Workflow === */}
              {isCompleted && (
                <>
                  <nav
                    ref={stepperRef}
                    className="hb-stepper-bar"
                    role="tablist"
                    aria-label="蓝图工作步骤"
                    onKeyDown={onStepperKeyDown}
                  >
                    {primarySteps.map((s) => {
                      const active = stage === s.id
                      return (
                        <button
                          key={s.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          className={`hb-step-tab ${active ? 'is-active' : ''}`}
                          onClick={() => goStage(s.id)}
                        >
                          <span className="hb-step-num">{s.num}</span>
                          <span className="hb-step-label">{s.label}</span>
                          {s.badge != null && <span className="hb-step-badge">{s.badge}</span>}
                        </button>
                      )
                    })}
                  </nav>

                  {/* STEP 01: Blueprint Summary / Audit Conclusion */}
                  {stage === 'blueprint' && (
                    <div className="hb-step-pane">
                      {/* Smart Next-Step Strip */}
                      {!isAudit ? (
                        <div className="hb-next-strip">
                          <div className="hb-next-strip-copy">
                            <span className="hb-next-dot" aria-hidden="true" />
                            <span>
                              {userQuestionCount > 0
                                ? `蓝图已就绪，还有 ${userQuestionCount} 项业务细节待你拍板，拍板后可升级更精准的新版。`
                                : '核心业务已确认完毕，可以在沙盒里试跑边界，或直接导出多角色交付包。'}
                            </span>
                          </div>
                          <div className="hb-next-strip-actions">
                            {userQuestionCount > 0 && (
                              <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={() => goStage('refine')}>
                                去拍板澄清 <IconArrowRight size={14} />
                              </button>
                            )}
                            {canPlay && (
                              <button type="button" className="hb-btn hb-btn-sm" onClick={() => goStage('play')}>
                                <IconPlayerPlay size={14} />沙盒试玩
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="hb-next-strip">
                          <div className="hb-next-strip-copy">
                            <span className="hb-next-dot" aria-hidden="true" />
                            <span>已完成代码只读体检。你可以核对下方差距证据，或直接基于反推需求生成改造蓝图。</span>
                          </div>
                          <div className="hb-next-strip-actions">
                            {hasInferredPrd && (
                              <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={() => goStage('prd')}>
                                查看反推需求并建蓝图 <IconArrowRight size={14} />
                              </button>
                            )}
                            {canRefine && (
                              <button type="button" className="hb-btn hb-btn-sm" onClick={() => goStage('refine')}>
                                补充重点重查
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {isAudit && <p className="hb-context-note">结论来自只读静态扫描，实际运行表现仍需启动验证。</p>}

                      {/* Clean Editorial Spec Table + Capability Chips */}
                      <TaskOverview
                        task={task}
                        title={heading}
                        onShowGaps={() => goStage('report')}
                        onOpenComponent={onOpenComponent}
                      />

                      {/* For Audit tasks, show full gap evidence directly in Step 01 */}
                      {isAudit && (result?.gaps?.length > 0) && (
                        <section className="hb-audit-gaps-section" aria-label="全部差距与代码依据">
                          <h2 className="hb-section-heading">逐项差距与代码证据</h2>
                          <GapOverview result={result} onOpenComponent={onOpenComponent} />
                        </section>
                      )}

                      {/* Clear Bottom Step Progression */}
                      <footer className="hb-step-footer">
                        <div className="hb-step-footer-info">
                          <strong>下一步做什么？</strong>
                          <span>
                            {isAudit
                              ? '可补充检查重点生成下一版体检报告，或在「完整资料」查看反推 PRD。'
                              : userQuestionCount > 0
                                ? `建议先去「02 拍板与修订」敲定关键业务问题（可用「帮我想想」快速选方向），再去试玩并导出。`
                                : '可以在沙盒里模拟真实用户测试权限红线，确认无误后导出交付包给研发。'}
                          </span>
                        </div>
                        <div className="hb-step-footer-actions">
                          {canRefine && (
                            <button type="button" className="hb-btn hb-btn-primary" onClick={() => goStage('refine')}>
                              <IconMessageQuestion size={16} />
                              {isAudit ? '02 补充重查' : `02 拍板与修订${userQuestionCount ? `（${userQuestionCount}）` : ''}`}
                              <IconArrowRight size={15} />
                            </button>
                          )}
                          {canPlay && (
                            <button type="button" className="hb-btn" onClick={() => goStage('play')}>
                              <IconPlayerPlay size={16} />03 沙盒试玩
                            </button>
                          )}
                          {!isAudit && outputReady && (
                            <button type="button" className="hb-btn hb-btn-ghost" onClick={() => setDelivOpen(true)}>
                              <IconPackage size={16} />导出交付包
                            </button>
                          )}
                        </div>
                      </footer>
                    </div>
                  )}

                  {/* STEP 02: Clarify Decisions + Incorporate Trial Feedback + Refine New Version */}
                  {stage === 'refine' && (
                    <div className="hb-step-pane hb-e1-qa-mode">
                      {playFeedback.length > 0 && (
                        <div className="hb-next-strip is-info">
                          <div className="hb-next-strip-copy">
                            <IconCheck size={16} />
                            <span>已从「沙盒试玩」带入 <strong>{playFeedback.length} 条</strong> 修改意见，可直接提交生成第 {revision + 1} 版，也可顺手拍板下方问题。</span>
                          </div>
                        </div>
                      )}

                      <section className="hb-e1-decisions-block is-dedicated" aria-label="拍板与修订">
                        <DecisionPanel
                          task={task}
                          storageScopeKey={storageScopeKey}
                          onNotify={onNotify}
                          extraNotes={combinedExtraNotes}
                          playFeedback={playFeedback}
                          onChangePlayFeedback={updatePlayFeedback}
                          focusKey={focusKey}
                          hideBackLink
                          canRefine={canRefine}
                          onOpenQuestions={(id) => setFocusKey({ id })}
                          onBack={() => goStage('blueprint')}
                          onRefined={(next, remainingFeedback) => {
                            setPlayFeedback(Array.isArray(remainingFeedback) ? remainingFeedback : [])
                            onRefreshList?.().catch((err) => onNotify(err.message, true))
                            onOpenTask(next.id, next)
                          }}
                        />
                      </section>
                    </div>
                  )}

                  {/* STEP 03: Unified Interactive Sandbox */}
                  {stage === 'play' && canPlay && (
                    <div className="hb-step-pane is-play">
                      <PlaygroundPanel
                        task={task}
                        canRefine={canRefine}
                        feedbackList={playFeedback}
                        onChangeFeedback={updatePlayFeedback}
                        onApplyFeedback={() => {
                          goStage('refine')
                          onNotify('试玩意见已带入「02 拍板与修订」，确认后点生成新版即可。')
                        }}
                        onNotify={onNotify}
                      />
                    </div>
                  )}

                  {/* STEP 04: Complete Materials & Engineering Docs (Secondary Sub-pills) */}
                  {stage === 'files' && (
                    <div className="hb-step-pane">
                      <div className="hb-subpill-bar" role="tablist" aria-label="资料分类">
                        {fileSubTabs.map(([id, label, Icon]) => (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            aria-selected={activeFileTab === id}
                            className={`hb-subpill ${activeFileTab === id ? 'is-active' : ''}`}
                            onClick={() => setFileTab(id)}
                          >
                            <Icon size={14} stroke={1.75} className="hb-icon" />
                            <span>{label}</span>
                          </button>
                        ))}
                      </div>

                      {activeFileTab === 'arch' && !isAudit && (
                        <div className="hb-paper">
                          <LayerDiagram result={result} />
                        </div>
                      )}
                      {activeFileTab === 'compare' && hasCompare && (
                        <RevisionSheet task={task} onOpenTask={onOpenTask} />
                      )}
                      {activeFileTab === 'outputs' && <OutputView {...shared} />}
                      {activeFileTab === 'process' && <ProcessView {...shared} />}
                      {(activeFileTab === 'report' || activeFileTab === 'prd') && activeFile && (
                        <div className="hb-paper">
                          <div className="hb-actions-row hb-studio-doc-actions">
                            {activeFileTab === 'prd' && docText && (
                              <button
                                type="button"
                                className="hb-btn hb-btn-sm hb-btn-primary"
                                onClick={() => onPlanFromPrd?.({ kind: 'plan', title: task.title + ' · 方案', input: docText })}
                              >
                                <SparkIcon />用这份需求新建蓝图
                              </button>
                            )}
                            <button type="button" className="hb-btn hb-btn-sm" onClick={handleCopyDoc} disabled={!docText}>
                              <CopyIcon />复制全文
                            </button>
                            <a className="hb-btn hb-btn-sm" href={artifactUrl(task.id, activeFile, true)} download={activeFile}>
                              <DownloadIcon />下载 Markdown
                            </a>
                            {task.files?.includes(task.kind + '.json') && (
                              <a className="hb-btn hb-btn-sm" href={artifactUrl(task.id, task.kind + '.json', true)} download={task.kind + '.json'}>
                                JSON
                              </a>
                            )}
                          </div>
                          {docError ? <p role="alert">{docError}</p> : doc?.file !== activeFile ? <div className="hb-empty">正在读取文档…</div> : <Markdown source={docText} />}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>

        {/* Zone 3: Right Collapsible Tech-Glass Execution Path Sidebar */}
        {task && (
          <ExecutionPathSidebar
            task={task}
            allComponents={allComponents}
            open={pathOpen}
            isOverlay={isNarrow}
            onClose={() => { userToggledPathRef.current = true; setPathOpen(false) }}
            onOpenComponent={onOpenComponent}
            Portal={Portal}
          />
        )}
      </div>

      {/* Dialogs (Panel-contained via PanelDialog) */}
      {versionOpen && task && (
        <SheetDialog title="版本记录" onClose={() => setVersionOpen(false)}>
          <p>当前为第 {revision} 版 · {fmtDateTime(task.created)}</p>
          {(parentExists || hasCompare) && (
            <div className="hb-actions-row" style={{ marginBottom: 12 }}>
              {parentExists && (
                <button type="button" className="hb-btn hb-btn-sm" onClick={() => { setVersionOpen(false); onOpenTask(task.parent_id) }}>
                  <ArrowLeftIcon />查看上一版
                </button>
              )}
              {hasCompare && (
                <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={() => { setVersionOpen(false); goStage('compare') }}>
                  对比改动
                </button>
              )}
            </div>
          )}
          {groupVersions.length > 1 ? (
            groupVersions.map((ver) => (
              <p key={ver.id}>
                {ver.id === task.id ? (
                  <strong>第 {ver.revision || 1} 版 · 当前查看 · {fmtDateTime(ver.created)}</strong>
                ) : (
                  <button type="button" className="hb-task-link" onClick={() => { setVersionOpen(false); onOpenTask(ver.id) }}>
                    第 {ver.revision || 1} 版 · {STATUS_TEXT[ver.status] || ver.status} · {fmtDateTime(ver.created)} <ArrowRightIcon />
                  </button>
                )}
              </p>
            ))
          ) : (
            <p>这是目前唯一的版本。拍板待定或补充需求后，点击生成新版即可保留历史对比。</p>
          )}
        </SheetDialog>
      )}

      {renameOpen && task && (
        <RenameTaskDialog
          task={task}
          groupCount={groupVersions.length || 1}
          onClose={() => setRenameOpen(false)}
          onRenamed={(res) => {
            if (res?.task) applyTaskSnapshot(res.task)
            onRefreshList?.().catch(() => {})
          }}
          onNotify={onNotify}
        />
      )}

      {deleteOpen && task && (
        <DeleteTaskDialog
          task={task}
          groupTasks={groupVersions.length > 0 ? groupVersions : [task]}
          storageScopeKey={storageScopeKey}
          onClose={() => setDeleteOpen(false)}
          onDeleted={async (deletedIds) => {
            if (onTasksDeleted) await onTasksDeleted(deletedIds)
            else {
              await onRefreshList?.()
              onBack?.()
            }
          }}
          onNotify={onNotify}
        />
      )}

      {delivOpen && task && !isAudit && (
        <DeliverablesSheet
          task={task}
          onClose={() => setDelivOpen(false)}
          onStartDshHandoff={() => { setHandoffNote(''); setHandoff(true) }}
          onNotify={onNotify}
        />
      )}

      {handoff && task && (
        <SheetDialog title="交接预览" onClose={() => setHandoff(false)}>
          <p>将新建 DSH 对话并尝试填入交接指令，由你确认发送。只交接已生成的第 {revision} 版。</p>
          {task.mock && <p>这是离线演示生成的方案，尚未经过模型评审。</p>}
          <textarea className="hb-textarea" readOnly aria-label="交接草稿" rows={8} value={buildHandoffPrompt(task)} onFocus={(e) => e.target.select()} />
          {handoffNote && <p role="alert">{handoffNote}</p>}
          <div className="hb-actions-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="hb-btn hb-btn-primary"
              disabled={busyAction === 'handoff'}
              onClick={async () => {
                setBusyAction('handoff')
                try { await handleHandoff() } finally { setBusyAction('') }
              }}
            >
              打开 DSH 对话 <ArrowRightIcon />
            </button>
            <button type="button" className="hb-btn" onClick={() => setHandoff(false)}>返回蓝图</button>
          </div>
        </SheetDialog>
      )}
    </div>
  )
}
