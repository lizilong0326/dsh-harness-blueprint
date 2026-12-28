import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  IconArrowUpCircle,
  IconBook2,
  IconHelpCircle,
  IconHome,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPencil,
  IconPlus,
  IconSelector,
  IconStack2,
  IconTrash,
} from '@tabler/icons-react'
import { apiGet, apiPost, subscribeEvents } from './api.js'
import { ComponentDrawer } from './components/ComponentDrawer.jsx'
import { CheckIcon } from './components/Icons.jsx'
import { OnboardingTour } from './components/OnboardingTour.jsx'
import { PanelOverlayProvider, useTopEscape } from './components/PanelOverlay.jsx'
import { DeleteTaskDialog, RenameTaskDialog, taskShortTitle } from './components/TaskDialogs.jsx'
import { UpdateDialog } from './components/UpdateDialog.jsx'
import { hasSeenOnboarding, markOnboardingSeen } from './onboarding.js'
import { CreateView } from './views/CreateView.jsx'
import { DetailView } from './views/DetailView.jsx'
import { HistoryView } from './views/HistoryView.jsx'
import { HomeView } from './views/HomeView.jsx'
import { LibraryView } from './views/LibraryView.jsx'
import { groupBlueprints } from './versions.js'

const shortTitle = taskShortTitle

function fmtShortTime(ts) {
  if (!ts) return ''
  try {
    return new Date(ts * 1000).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    })
  } catch {
    return ''
  }
}

function recentDotClass(t) {
  if (!t) return 'is-muted'
  if (t.status === 'running' || t.status === 'stopping') return 'is-running'
  if (t.status === 'failed') return 'is-err'
  if (t.status === 'completed') {
    if (t.mock) return 'is-muted'
    if (t.summary?.reviewOk === false || t.summary?.designCheckOk === false) return 'is-warn'
    return 'is-done'
  }
  return 'is-muted'
}

function BrandGlyph() {
  return (
    <span className="hb-e1-brand-glyph" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M12 2.5L20.5 7.25V16.75L12 21.5L3.5 16.75V7.25L12 2.5Z" fill="#2563EB" />
        <path d="M12 2.5L20.5 7.25L12 12L3.5 7.25L12 2.5Z" fill="#FFFFFF" fillOpacity="0.22" />
        <path d="M12 12V21.5L20.5 16.75V7.25L12 12Z" fill="#0F172A" fillOpacity="0.16" />
      </svg>
    </span>
  )
}

export function App({ ctx, Portal }) {
  const rootRef = useRef(null)
  // Measure `.hb-root` directly inside its owner component so `rootRef.current` is always attached
  // when `useLayoutEffect` runs (React 18 runs child layout effects before attaching parent refs).
  // Threshold 880px keeps standard 1280px DSH Desktop panes (~1020px) docked without overlay flash.
  const [shellWidth, setShellWidth] = useState(1024)
  const [shellHeight, setShellHeight] = useState(760)
  const isNarrow = shellWidth < 880
  const [leftOpen, setLeftOpen] = useState(false)
  const [leftOpenIntentSeq, setLeftOpenIntentSeq] = useState(0)
  const layoutMeasuredRef = useRef(false)
  const prevNarrowRef = useRef(null)

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return undefined
    const measure = (w, h) => {
      if (h && Number.isFinite(h)) setShellHeight(h)
      if (!w || !Number.isFinite(w)) return
      setShellWidth(w)
      const narrow = w < 880
      if (!layoutMeasuredRef.current) {
        layoutMeasuredRef.current = true
        prevNarrowRef.current = narrow
        setLeftOpen(!narrow)
      } else if (prevNarrowRef.current !== narrow) {
        prevNarrowRef.current = narrow
        setLeftOpen(!narrow)
      }
    }
    const rect = el.getBoundingClientRect()
    measure(rect.width, rect.height)
    if (typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect
      measure(cr?.width, cr?.height)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const toggleLeft = useCallback(() => {
    setLeftOpen((prev) => {
      const next = !prev
      if (next) setLeftOpenIntentSeq((n) => n + 1)
      return next
    })
  }, [])

  return (
    <div ref={rootRef} className="hb-root" lang="zh-CN">
      <PanelOverlayProvider rootRef={rootRef}>
        <AppShell
          ctx={ctx}
          Portal={Portal}
          shellWidth={shellWidth}
          shellHeight={shellHeight}
          isNarrow={isNarrow}
          leftOpen={leftOpen}
          setLeftOpen={setLeftOpen}
          toggleLeft={toggleLeft}
          leftOpenIntentSeq={leftOpenIntentSeq}
        />
      </PanelOverlayProvider>
    </div>
  )
}

function AppShell({ ctx, Portal, shellWidth, shellHeight, isNarrow, leftOpen, setLeftOpen, toggleLeft, leftOpenIntentSeq }) {
  const [bootstrap, setBootstrap] = useState(null)
  const [tasks, setTasks] = useState([])
  const [view, setView] = useState('home') // home | new | history | library | task
  const [origin, setOrigin] = useState('home')
  const [selectedTaskId, setSelectedTaskId] = useState(null)
  const [taskStart, setTaskStart] = useState('blueprint')
  const [createdTask, setCreatedTask] = useState(null)
  const [createIntent, setCreateIntent] = useState(null) // { mode: 'direct'|'intake'|'audit', mock?: boolean, _ts }
  const [drawerComp, setDrawerComp] = useState(null)
  const [prefill, setPrefill] = useState(null)
  const [modelOpen, setModelOpen] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  const [updateInfo, setUpdateInfo] = useState(null)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [dismissedUpdateVer, setDismissedUpdateVer] = useState('')
  const [toast, setToast] = useState(null)
  const tourCheckedScopeRef = useRef(null)
  const updateCheckedRef = useRef(false)
  const [loadError, setLoadError] = useState('')
  const [renameTarget, setRenameTarget] = useState(null) // { task, group }
  const [deleteTarget, setDeleteTarget] = useState(null) // { task, group }

  const scrollRef = useRef(null)
  const modelTriggerRef = useRef(null)
  const modelMenuRef = useRef(null)
  const toastTimerRef = useRef(null)
  const taskRequestId = useRef(0)
  const tasksInFlightRef = useRef(false)
  const tasksQueuedRef = useRef(false)
  const settingsSeqRef = useRef(0)

  useTopEscape(Boolean(isNarrow && leftOpen), () => setLeftOpen(false))
  useTopEscape(modelOpen, () => setModelOpen(false))

  const notify = useCallback((message, error = false) => {
    setToast({ message, error })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), error ? 5500 : 3200)
  }, [])

  const refreshBootstrap = useCallback(async () => {
    const seq = settingsSeqRef.current
    const data = await apiGet('/bootstrap')
    if (seq !== settingsSeqRef.current) return data
    setLoadError('')
    setBootstrap(data)
    return data
  }, [])

  const refreshTasks = useCallback(async () => {
    if (tasksInFlightRef.current) {
      tasksQueuedRef.current = true
      return null
    }
    tasksInFlightRef.current = true
    const id = ++taskRequestId.current
    try {
      const list = await apiGet('/tasks')
      if (id === taskRequestId.current) setTasks(Array.isArray(list) ? list : [])
      return list
    } finally {
      tasksInFlightRef.current = false
      if (tasksQueuedRef.current) {
        tasksQueuedRef.current = false
        queueMicrotask(() => { refreshTasks().catch(() => {}) })
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    refreshBootstrap()
      .catch((err) => { if (active) setLoadError(err.message || '无法连接到工作台服务。') })
    return () => { active = false }
  }, [refreshBootstrap])

  useEffect(() => {
    const onDown = (e) => {
      if (modelTriggerRef.current?.contains(e.target) || modelMenuRef.current?.contains(e.target)) return
      setModelOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  useEffect(() => {
    if (!leftOpen) setModelOpen(false)
  }, [leftOpen])

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  const busy = tasks.some((t) => t.status === 'running' || t.status === 'stopping')
  useEffect(() => {
    const refresh = () => { if (!document.hidden) refreshTasks().catch(() => {}) }
    refresh()
    const interval = busy ? setInterval(refresh, 3000) : null
    document.addEventListener('visibilitychange', refresh)
    return () => {
      if (interval) clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [busy, view, refreshTasks])

  // Subscribe to global list events — only trigger full refresh on lifecycle/list mutations, never on 120ms stream ticks.
  useEffect(() => {
    let refreshTimer = null
    const scheduleRefresh = () => {
      if (refreshTimer) return
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        refreshTasks().catch(() => {})
      }, 250)
    }
    const unsub = subscribeEvents({
      onEvent: (ev) => {
        if (!ev) return
        if (ev.type === 'tasks:refresh' || ev.type === 'task:deleted' || (ev.type === 'task:update' && ev.lifecycle)) {
          scheduleRefresh()
        }
      },
    })
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer)
      unsub()
    }
  }, [refreshTasks])

  useEffect(() => { scrollRef.current?.scrollTo(0, 0) }, [view, selectedTaskId])

  const closeComponent = useCallback(() => setDrawerComp(null), [])

  const navigate = useCallback((nextView) => {
    setView(nextView)
    if (isNarrow) setLeftOpen(false)
    scrollRef.current?.scrollTo(0, 0)
  }, [isNarrow])

  const startCreate = useCallback((mode = 'direct', opts = {}) => {
    if (opts.prefill) {
      setPrefill({ ...opts.prefill, _ts: Date.now() })
    }
    setCreateIntent({ mode, mock: Boolean(opts.mock), _ts: Date.now() })
    setView('new')
    if (isNarrow) setLeftOpen(false)
    scrollRef.current?.scrollTo(0, 0)
  }, [isNarrow])

  const handleTasksDeleted = useCallback(async (deletedIds = []) => {
    const removed = new Set(deletedIds)
    const fresh = await refreshTasks().catch(() => null)
    if (view === 'task' && selectedTaskId && removed.has(selectedTaskId)) {
      const remaining = Array.isArray(fresh) ? fresh : tasks.filter((t) => !removed.has(t.id))
      setSelectedTaskId(null)
      setView(remaining.length > 0 ? 'history' : 'home')
    }
  }, [refreshTasks, view, selectedTaskId, tasks])

  const openTask = useCallback((id, created = null, section = 'blueprint') => {
    setTaskStart(section)
    setCreatedTask(created)
    if (view !== 'task') setOrigin(view)
    setSelectedTaskId(id)
    setView('task')
    if (isNarrow) setLeftOpen(false)
  }, [view, isNarrow])

  const selectModel = async (override) => {
    setModelOpen(false)
    const seq = ++settingsSeqRef.current
    try {
      const updated = await apiPost('/settings', { modelOverride: override })
      if (seq === settingsSeqRef.current) setBootstrap(updated)
      notify(override ? `已切换工作台模型为 ${override.model}` : '已恢复跟随 DSH 默认模型。')
    } catch (err) {
      notify(err.message, true)
    }
  }

  const allGroups = useMemo(() => groupBlueprints(tasks), [tasks])
  const recentGroups = useMemo(() => allGroups.slice(0, 8), [allGroups])
  const totalGroups = allGroups.length
  const duplicateRecentKeys = useMemo(() => {
    const counts = new Map()
    for (const group of recentGroups) {
      const t = group[0]
      const k = `${shortTitle(t)}|${fmtShortTime(t.created)}`
      counts.set(k, (counts.get(k) || 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, c]) => c > 1).map(([k]) => k))
  }, [recentGroups])

  const route = bootstrap?.activeRoute
  const defRoute = bootstrap?.models?.default
  const providers = bootstrap?.models?.providers || []
  const routeLabel = route?.model || '未配置模型'
  const storageScopeKey = bootstrap?.storageScopeKey || null
  const menuMaxHeight = Math.max(160, Math.min(360, (shellHeight || 760) - 76))

  useEffect(() => {
    if (!storageScopeKey || tourCheckedScopeRef.current === storageScopeKey) return
    tourCheckedScopeRef.current = storageScopeKey
    if (!hasSeenOnboarding(undefined, storageScopeKey)) {
      setTourOpen(true)
    }
  }, [storageScopeKey])

  const closeTour = useCallback(() => {
    setTourOpen(false)
    if (storageScopeKey) markOnboardingSeen(undefined, storageScopeKey)
  }, [storageScopeKey])

  const replayTour = useCallback(() => {
    setModelOpen(false)
    setTourOpen(true)
  }, [])

  // Non-blocking background plugin update check (silent on offline/hosted/error)
  useEffect(() => {
    if (!storageScopeKey) return
    try {
      setDismissedUpdateVer(localStorage.getItem(`hb_update_dismissed_v1:${storageScopeKey}`) || '')
    } catch {
      setDismissedUpdateVer('')
    }
    if (updateCheckedRef.current) return
    updateCheckedRef.current = true
    apiGet('/version-check')
      .then((res) => { if (res && typeof res === 'object') setUpdateInfo(res) })
      .catch(() => {})
  }, [storageScopeKey])

  const recheckUpdate = useCallback(async () => {
    setCheckingUpdate(true)
    try {
      const res = await apiGet('/version-check?force=1')
      if (res && typeof res === 'object') {
        setUpdateInfo(res)
        if (res.hasUpdate) notify(`检测到新版本 v${res.latestVersion}`)
        else if (res.ok) notify(`当前 v${res.currentVersion} 已是最新版本`)
        else notify('暂时无法连接到更新源，请稍后重试。', true)
      }
    } catch {
      notify('暂时无法连接到更新源，请稍后重试。', true)
    } finally {
      setCheckingUpdate(false)
    }
  }, [notify])

  const dismissUpdateVersion = useCallback((ver) => {
    const clean = String(ver || '').trim()
    setDismissedUpdateVer(clean)
    if (!storageScopeKey) return
    try { localStorage.setItem(`hb_update_dismissed_v1:${storageScopeKey}`, clean) } catch { /* ignore */ }
  }, [storageScopeKey])

  const showUpdateBadge = Boolean(
    updateInfo?.hasUpdate
    && updateInfo.latestVersion
    && dismissedUpdateVer !== updateInfo.latestVersion,
  )

  const activeNav = view === 'task' ? origin : view
  const pageTitle = view === 'home'
    ? '工作台首页'
    : view === 'history'
      ? '我的蓝图'
      : view === 'library'
        ? '能力百科'
        : '新建蓝图'

  const renderSidebarModelMenu = () => {
    if (!modelOpen || !leftOpen) return null
    return (
      <div
        ref={modelMenuRef}
        className="hb-menu hb-sidebar-model-menu"
        role="menu"
        aria-label="选择工作台模型"
        style={{ maxHeight: menuMaxHeight }}
      >
        <button
          type="button"
          className={`hb-menu-item ${!bootstrap?.modelOverride ? 'is-selected' : ''}`}
          onClick={() => selectModel(null)}
        >
          <div style={{ minWidth: 0 }}>
            <div>跟随 DSH 默认模型</div>
            {defRoute && <div className="hb-menu-sub">{defRoute.provider}/{defRoute.model}</div>}
          </div>
          {!bootstrap?.modelOverride && <CheckIcon />}
        </button>
        <div className="hb-menu-sep" />
        {providers.length === 0 ? (
          <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--hb-text-3)' }}>
            暂无可用模型，请按 <strong>{typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '') ? '⌘,' : 'Ctrl + ,'}</strong> 打开 DSH「设置 → 模型」配置。
          </div>
        ) : (
          providers.map((p) => (
            <React.Fragment key={p.provider}>
              <div className="hb-menu-group">{p.name}</div>
              {p.models.map((m) => {
                const selected = bootstrap?.modelOverride?.provider === p.provider && bootstrap?.modelOverride?.model === m.id
                return (
                  <button
                    key={`${p.provider}/${m.id}`}
                    type="button"
                    className={`hb-menu-item ${selected ? 'is-selected' : ''}`}
                    onClick={() => selectModel({ provider: p.provider, model: m.id })}
                  >
                    <span className="hb-trunc">{m.name}</span>
                    {selected && <CheckIcon />}
                  </button>
                )
              })}
            </React.Fragment>
          ))
        )}
      </div>
    )
  }

  return (
    <>
      {/* Narrow backdrop for left drawer (strictly inside .hb-root) */}
      {isNarrow && leftOpen && (
        <div className="hb-e1-scrim is-left" aria-hidden="true" onClick={() => setLeftOpen(false)} />
      )}

      {/* Zone 1: Left Collapsible Pearl-White Navigation Sidebar */}
      <aside
        className={`hb-e1-left-rail ${leftOpen ? 'is-open' : 'is-closed'} ${isNarrow ? 'is-overlay' : 'is-docked'}`}
        aria-label="蓝图导航栏"
        aria-hidden={!leftOpen}
      >
        <div className="hb-e1-left-inner">
          <div className="hb-e1-left-brand-row">
            <button
              type="button"
              className="hb-brand"
              aria-label="产品蓝图首页"
              title={updateInfo?.currentVersion ? `产品蓝图工作台 v${updateInfo.currentVersion}` : '产品蓝图工作台'}
              tabIndex={leftOpen ? 0 : -1}
              onClick={() => navigate('home')}
            >
              <BrandGlyph />
              <span className="hb-brand-text">产品蓝图</span>
            </button>
            <div className="hb-e1-brand-tools">
              <button
                type="button"
                className="hb-e1-icon-btn"
                aria-label="查看使用引导"
                title="查看使用引导"
                tabIndex={leftOpen ? 0 : -1}
                onClick={replayTour}
              >
                <IconHelpCircle size={16} stroke={1.75} className="hb-icon" />
              </button>
              <button
                type="button"
                className="hb-e1-icon-btn"
                aria-label="收起导航栏"
                title="收起导航栏"
                tabIndex={leftOpen ? 0 : -1}
                onClick={() => setLeftOpen(false)}
              >
                <IconLayoutSidebarLeftCollapse size={16} stroke={1.75} className="hb-icon" />
              </button>
            </div>
          </div>

          <div className="hb-e1-left-cta" data-tour="new-btn">
            <button
              type="button"
              className={`hb-btn hb-btn-primary hb-e1-new-btn ${view === 'new' ? 'is-current' : ''}`}
              aria-current={view === 'new' ? 'page' : undefined}
              tabIndex={leftOpen ? 0 : -1}
              onClick={() => startCreate('direct')}
            >
              <IconPlus size={16} stroke={1.75} className="hb-icon" />
              <span>新建蓝图</span>
            </button>
          </div>

          <nav className="hb-e1-left-nav" aria-label="主导航" data-tour="nav-group">
            {[
              ['home', '工作台首页', IconHome, null],
              ['history', '我的蓝图', IconStack2, totalGroups || null],
              ['library', '能力百科', IconBook2, `${bootstrap?.components?.length || 17} 项`],
            ].map(([id, label, Icon, badge]) => {
              const current = activeNav === id && view !== 'task'
              return (
                <button
                  key={id}
                  type="button"
                  className={`hb-e1-nav-item ${current ? 'is-active' : ''}`}
                  aria-current={current ? 'page' : undefined}
                  tabIndex={leftOpen ? 0 : -1}
                  onClick={() => navigate(id)}
                >
                  <Icon size={16} stroke={1.75} className="hb-icon" />
                  <span className="hb-e1-nav-label">{label}</span>
                  {badge !== null && <span className="hb-e1-nav-badge">{badge}</span>}
                </button>
              )
            })}
          </nav>

          <div className="hb-e1-left-section">
            <div className="hb-e1-left-sec-head">
              <span>最近蓝图</span>
              {totalGroups > recentGroups.length && (
                <button type="button" tabIndex={leftOpen ? 0 : -1} onClick={() => navigate('history')}>
                  全部
                </button>
              )}
            </div>
            <div className="hb-e1-recent-list">
              {recentGroups.length === 0 ? (
                <div className="hb-e1-recent-empty">还没有蓝图，点上方新建一个想法</div>
              ) : (
                recentGroups.map((group) => {
                  const t = group[0]
                  const viewed = view === 'task' ? group.find((g) => g.id === selectedTaskId) : null
                  const isSelected = Boolean(viewed)
                  const viewingOlder = Boolean(viewed && viewed.id !== t.id)
                  const dotCls = recentDotClass(viewed || t)
                  const activeItem = viewed || t
                  const dupKey = `${shortTitle(t)}|${fmtShortTime(t.created)}`
                  const shortId = duplicateRecentKeys.has(dupKey) ? `#${String(activeItem.id || '').slice(-4)}` : null
                  const subParts = [
                    t.kind === 'audit' ? '体检' : '方案',
                    fmtShortTime(activeItem.created),
                    activeItem.mock ? '演示' : null,
                    viewingOlder ? `正看 V${viewed.revision || 1}` : (group.length > 1 ? `共 ${group.length} 版` : null),
                    shortId,
                  ].filter(Boolean)
                  const tipText = [
                    shortTitle(t),
                    `最新 V${t.revision || 1}${viewingOlder ? `（正在查看 V${viewed.revision || 1}）` : ''}`,
                    fmtShortTime(t.created),
                    t.id,
                  ].filter(Boolean).join(' · ')
                  const isLive = activeItem.status === 'running' || activeItem.status === 'stopping'
                  return (
                    <div key={t.id} className={`hb-e1-recent-row ${isSelected ? 'is-active' : ''}${!isLive ? ' has-actions' : ''}`}>
                      <button
                        type="button"
                        className={`hb-e1-recent-item ${isSelected ? 'is-active' : ''}`}
                        title={tipText}
                        tabIndex={leftOpen ? 0 : -1}
                        onClick={() => openTask(t.id)}
                      >
                        <span className={`hb-e1-status-dot ${dotCls}`} aria-hidden="true" />
                        <span className="hb-e1-recent-copy">
                          <span className="hb-e1-recent-title">{shortTitle(t)}</span>
                          {subParts.length > 0 && (
                            <span className="hb-e1-recent-sub">{subParts.join(' · ')}</span>
                          )}
                        </span>
                        <span className="hb-e1-ver-tag">V{t.revision || 1}</span>
                      </button>
                      {!isLive && (
                        <div className="hb-e1-recent-actions">
                          <button
                            type="button"
                            className="hb-e1-mini-btn"
                            tabIndex={leftOpen ? 0 : -1}
                            aria-label={`重命名「${shortTitle(t)}」`}
                            title="重命名"
                            onClick={(e) => { e.stopPropagation(); setRenameTarget({ task: activeItem, group }) }}
                          >
                            <IconPencil size={14} stroke={1.75} className="hb-icon" />
                          </button>
                          <button
                            type="button"
                            className="hb-e1-mini-btn is-danger"
                            tabIndex={leftOpen ? 0 : -1}
                            aria-label={`删除「${shortTitle(t)}」`}
                            title="删除"
                            onClick={(e) => { e.stopPropagation(); setDeleteTarget({ task: activeItem, group }) }}
                          >
                            <IconTrash size={14} stroke={1.75} className="hb-icon" />
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <div className="hb-e1-left-foot">
            {showUpdateBadge && (
              <button
                type="button"
                className="hb-e1-update-pill"
                tabIndex={leftOpen ? 0 : -1}
                title={`发现新版本 v${updateInfo.latestVersion}，点击查看一键升级方式`}
                onClick={() => { setModelOpen(false); setUpdateOpen(true) }}
              >
                <IconArrowUpCircle size={14} stroke={1.75} className="hb-icon" />
                <span className="hb-trunc">发现新版本 v{updateInfo.latestVersion}</span>
              </button>
            )}
            <button
              ref={modelTriggerRef}
              type="button"
              data-tour="model-switcher"
              className={`hb-e1-model-trigger${modelOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={modelOpen}
              tabIndex={leftOpen ? 0 : -1}
              title={route ? `点击切换模型（当前：${route.provider}/${route.model}）` : '未配置模型，点击查看设置'}
              onClick={() => {
                setModelOpen((v) => !v)
                if (!modelOpen) refreshBootstrap().catch(() => {})
              }}
            >
              <span className={`hb-e1-foot-dot ${route ? '' : 'is-warn'}`} aria-hidden="true" />
              <span className="hb-trunc">{routeLabel}</span>
              <IconSelector size={14} stroke={1.75} className="hb-icon hb-e1-model-chev" />
            </button>
          </div>
        </div>
      </aside>

      {renderSidebarModelMenu()}

      {/* Zone 2 (+ Zone 3 inside DetailView): Center Workspace */}
      <div className="hb-e1-workspace">
        {view !== 'task' ? (
          <>
            <header className="hb-topbar">
              <div className="hb-topbar-left">
                {(!leftOpen || isNarrow) && (
                  <button
                    type="button"
                    className="hb-e1-icon-btn"
                    aria-label="展开导航栏"
                    title="展开导航栏"
                    onClick={toggleLeft}
                  >
                    <IconLayoutSidebarLeftExpand size={16} stroke={1.75} className="hb-icon" />
                  </button>
                )}
                <span className="hb-topbar-crumb">{pageTitle}</span>
              </div>
            </header>

            <main ref={scrollRef} className="hb-scroll" data-view={view}>
              {loadError && (
                <div className="hb-container">
                  <div className="hb-banner is-err hb-busy" role="alert">
                    <span>{loadError}</span>
                    <button type="button" className="hb-btn hb-btn-sm" onClick={() => refreshBootstrap().catch((err) => setLoadError(err.message))}>重新连接</button>
                  </div>
                </div>
              )}

              {view === 'home' && (
                storageScopeKey ? (
                  <HomeView
                    key={storageScopeKey}
                    bootstrap={bootstrap}
                    tasks={tasks}
                    storageScopeKey={storageScopeKey}
                    onStartCreate={startCreate}
                    onOpenTask={openTask}
                    onNavigate={navigate}
                    onCreated={(t) => { refreshTasks().catch(() => {}); openTask(t.id, t) }}
                    onRenameGroup={(task, group) => setRenameTarget({ task, group })}
                    onDeleteGroup={(task, group) => setDeleteTarget({ task, group })}
                    onNotify={notify}
                  />
                ) : !loadError ? (
                  <div className="hb-start"><div className="hb-empty">正在加载工作台配置…</div></div>
                ) : null
              )}

              {view === 'new' && (
                storageScopeKey ? (
                  <CreateView
                    key={storageScopeKey}
                    ctx={ctx}
                    bootstrap={bootstrap}
                    tasks={tasks}
                    storageScopeKey={storageScopeKey}
                    createIntent={createIntent}
                    onConsumeIntent={() => setCreateIntent(null)}
                    prefill={prefill}
                    onConsumePrefill={() => setPrefill(null)}
                    onCreated={(t) => { refreshTasks().catch(() => {}); openTask(t.id, t) }}
                    onOpenTask={openTask}
                    onNavigate={navigate}
                    onNotify={notify}
                  />
                ) : !loadError ? (
                  <div className="hb-start"><div className="hb-empty">正在加载工作台配置…</div></div>
                ) : null
              )}

              {view === 'history' && (
                <HistoryView
                  tasks={tasks}
                  bootstrap={bootstrap}
                  storageScopeKey={storageScopeKey}
                  onOpenTask={openTask}
                  onStartCreate={startCreate}
                  onNavigate={navigate}
                  onRefresh={refreshTasks}
                  onTasksDeleted={handleTasksDeleted}
                  onNotify={notify}
                />
              )}

              {view === 'library' && (
                <LibraryView
                  components={bootstrap?.components || []}
                  onOpenComponent={setDrawerComp}
                />
              )}
            </main>
          </>
        ) : (
          selectedTaskId && (
            <DetailView
              ctx={ctx}
              key={selectedTaskId}
              taskId={selectedTaskId}
              initialTask={createdTask}
              initialSection={taskStart}
              allComponents={bootstrap?.components || []}
              storageScopeKey={storageScopeKey}
              shellWidth={shellWidth}
              isNarrow={isNarrow}
              leftOpen={leftOpen}
              leftOpenIntentSeq={leftOpenIntentSeq}
              onToggleLeft={toggleLeft}
              onCloseLeft={() => setLeftOpen(false)}
              onBack={() => navigate(origin === 'new' ? 'home' : origin)}
              backLabel={origin === 'history' ? '返回我的蓝图' : '返回首页'}
              onOpenTask={openTask}
              onOpenComponent={setDrawerComp}
              onPlanFromPrd={(data) => startCreate('direct', { prefill: data })}
              onRefreshList={refreshTasks}
              onTasksDeleted={handleTasksDeleted}
              onNotify={notify}
              Portal={Portal}
            />
          )
        )}
      </div>

      {renameTarget && (
        <RenameTaskDialog
          task={renameTarget.task}
          groupCount={renameTarget.group?.length || 1}
          onClose={() => setRenameTarget(null)}
          onRenamed={() => { refreshTasks().catch(() => {}) }}
          onNotify={notify}
        />
      )}

      {deleteTarget && (
        <DeleteTaskDialog
          task={deleteTarget.task}
          groupTasks={deleteTarget.group}
          storageScopeKey={storageScopeKey}
          onClose={() => setDeleteTarget(null)}
          onDeleted={handleTasksDeleted}
          onNotify={notify}
        />
      )}

      {updateOpen && updateInfo && (
        <UpdateDialog
          info={updateInfo}
          checking={checkingUpdate}
          onRecheck={recheckUpdate}
          onDismissVersion={dismissUpdateVersion}
          onClose={() => setUpdateOpen(false)}
          onNotify={notify}
        />
      )}

      <OnboardingTour open={tourOpen} onClose={closeTour} />

      <ComponentDrawer
        componentId={drawerComp}
        onClose={closeComponent}
        onNotify={notify}
        Portal={Portal}
      />

      {toast && (
        <div className={`hb-toast ${toast.error ? 'is-err' : ''}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      )}
    </>
  )
}
