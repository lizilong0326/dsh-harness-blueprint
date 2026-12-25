import React, { useEffect, useMemo, useRef, useState } from 'react'
import { animate, stagger } from 'animejs'
import {
  IconArrowRight,
  IconFolderSearch,
  IconMessageCircle,
  IconPencil,
  IconTrash,
} from '@tabler/icons-react'
import { apiPost } from '../api.js'
import { Examples } from '../components/Examples.jsx'
import { SavedIdeas } from '../components/SavedIdeas.jsx'
import { taskShortTitle } from '../components/TaskDialogs.jsx'
import { ideasStorageKey, readIdeas, taskRequest, updateIdeas } from '../ideas.js'
import { useMotionEffect } from '../motion.js'
import { groupBlueprints } from '../versions.js'

const FLOW_STEPS = [
  ['01', '写想法 / 理需求'],
  ['02', 'AI 推导产品蓝图'],
  ['03', '拍板待定与沙盒试玩'],
  ['04', '按角色导出交付包'],
]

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

function statusPill(t) {
  if (t.status === 'running' || t.status === 'stopping') return { cls: 'is-running', label: '生成中' }
  if (t.status === 'failed') return { cls: 'is-failed', label: '未成功' }
  if (t.status === 'stopped' || t.status === 'interrupted') return { cls: 'is-muted', label: '可继续' }
  if (t.mock) return { cls: 'is-muted', label: '离线演示' }
  if (t.summary?.reviewOk === false || t.summary?.designCheckOk === false) return { cls: 'is-warn', label: '待核实' }
  return { cls: 'is-completed', label: '已完成' }
}

export function HomeView({
  bootstrap,
  tasks,
  storageScopeKey = 'local',
  onStartCreate,
  onOpenTask,
  onNavigate,
  onCreated,
  onRenameGroup,
  onDeleteGroup,
  onNotify,
}) {
  const localPathsAllowed = bootstrap?.localPathsAllowed !== false
  const [ideas, setIdeas] = useState(() => readIdeas(undefined, storageScopeKey))
  const [pending, setPending] = useState(null)
  const homeRef = useRef(null)
  const submittingRef = useRef(false)

  const groups = useMemo(() => groupBlueprints(tasks), [tasks])
  const recentGroups = useMemo(() => groups.slice(0, 6), [groups])
  const active = tasks.find((t) => ['running', 'stopping'].includes(t.status))
  const missingModel = Boolean(bootstrap && !bootstrap.activeRoute)
  const runDisabled = Boolean(pending || active || !bootstrap || missingModel)

  useEffect(() => {
    setIdeas(readIdeas(undefined, storageScopeKey))
  }, [storageScopeKey])

  useEffect(() => {
    const iKey = ideasStorageKey(storageScopeKey)
    const refresh = (e) => {
      if (!e.key || e.key === iKey) setIdeas(readIdeas(undefined, storageScopeKey))
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storageScopeKey])

  useMotionEffect(homeRef, (_, root) => {
    const els = root.querySelectorAll('.hb-home-hero, .hb-home-entry-card, .hb-home-recent-card')
    animate(els, {
      opacity: [0, 1],
      y: [8, 0],
      duration: 240,
      delay: stagger(28),
      ease: 'out(3)',
      onComplete: () => {
        for (const el of els) el.style.transform = ''
      },
    })
  }, [])

  function removeIdea(item) {
    try {
      setIdeas(updateIdeas(item, true, undefined, storageScopeKey))
      onNotify?.('已移除这条草稿')
    } catch (err) {
      onNotify?.(err.message, true)
    }
  }

  async function quickRun(item) {
    if (submittingRef.current || runDisabled) return
    submittingRef.current = true
    setPending(item)
    try {
      const body = taskRequest(
        { kind: 'plan', title: '', input: '', project: '', mock: false, maxCalls: 16, maxTokens: 400000 },
        item,
      )
      const created = await apiPost('/tasks', body)
      onCreated?.(created)
    } catch (err) {
      onNotify?.(err.message || '启动失败，请进入新建页调整后重试。', true)
    } finally {
      submittingRef.current = false
      setPending(null)
    }
  }

  const entries = [
    {
      id: 'direct',
      title: '直接写想法 / 传文档',
      desc: <>已有清晰点子或 <span className="hb-nowrap">PRD？</span>进入专注编辑器，拖入文档一键推导蓝图。</>,
      cta: '开始编写',
      Icon: IconPencil,
      accent: true,
    },
    {
      id: 'intake',
      title: 'AI 对话帮我梳理',
      desc: <>思路还不够成型？<span className="hb-nowrap">2–6 轮对话</span>帮你厘清目标、使用人、流程与红线。</>,
      cta: '开始对话',
      Icon: IconMessageCircle,
    },
    ...(localPathsAllowed ? [{
      id: 'audit',
      title: '体检已有项目',
      desc: <>只读扫描本地代码，对照 17 项能力找差距，附代码证据并<span className="hb-nowrap">反推 PRD。</span></>,
      cta: '选择目录',
      Icon: IconFolderSearch,
    }] : []),
  ]

  return (
    <div ref={homeRef} className="hb-home-hub">
      <header className="hb-home-hero">
        <h1>产品蓝图工作台</h1>
        <p>把想法、需求文档或已有代码，变成可拍板、可试玩、可交研发的完整 Agent 产品方案。</p>
        <ol className="hb-flow-strip" aria-label="工作台流程">
          {FLOW_STEPS.map(([num, label], i) => (
            <li key={num} className={i === 0 ? 'is-start' : ''}>
              <span className="hb-flow-num">{num}</span>
              <span className="hb-flow-label">{label}</span>
            </li>
          ))}
        </ol>
      </header>

      {active && (
        <div className="hb-banner hb-busy">
          <span>「{active.title}」{active.status === 'stopping' ? '正在停止' : '正在生成中'}，完成后可新建下一份蓝图。</span>
          <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={() => onOpenTask(active.id, null, 'blueprint')}>
            查看当前进度 <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
          </button>
        </div>
      )}

      {missingModel && (
        <div className="hb-banner is-warn hb-busy">
          <span>尚未配置可用模型，请在左下角侧边栏切换模型，或进入新建页开启「离线演示」体验全流程。</span>
          <button type="button" className="hb-btn hb-btn-sm" onClick={() => onStartCreate('direct', { mock: true })}>
            离线演示体验
          </button>
        </div>
      )}

      {/* Primary Entry Launchpad */}
      <section className="hb-home-section" aria-label="快速开始">
        <div className={`hb-home-entry-grid${entries.length === 2 ? ' is-two' : ''}`}>
          {entries.map(({ id, title, desc, cta, Icon, accent }) => (
            <button
              key={id}
              type="button"
              className={`hb-home-entry-card${accent ? ' is-featured' : ''}`}
              onClick={() => onStartCreate(id)}
            >
              <span className="hb-home-entry-icon"><Icon size={20} stroke={1.75} className="hb-icon" /></span>
              <div className="hb-home-entry-body">
                <strong>{title}</strong>
                <span>{desc}</span>
              </div>
              <span className="hb-home-entry-cta">
                {cta} <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Recent Blueprints Overview */}
      {recentGroups.length > 0 && (
        <section className="hb-home-section" aria-label="过往蓝图">
          <div className="hb-home-sec-head">
            <div>
              <h2>过往蓝图 <small>{groups.length}</small></h2>
              <span>继续审阅、拍板待定或试玩已生成的方案</span>
            </div>
            <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={() => onNavigate('history')}>
              管理全部蓝图 <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
            </button>
          </div>
          <div className="hb-home-recent-grid">
            {recentGroups.map((group) => {
              const latest = group[0]
              const title = taskShortTitle(latest)
              const st = statusPill(latest)
              const running = latest.status === 'running' || latest.status === 'stopping'
              const pendingQ = latest.status === 'completed' ? (latest.summary?.questionCount || 0) : 0
              return (
                <article key={latest.id} className={`hb-home-recent-card${!running ? ' has-actions' : ''}`}>
                  <button
                    type="button"
                    className="hb-home-recent-open"
                    onClick={() => onOpenTask(latest.id)}
                    title={`${title} · ${latest.id}`}
                  >
                    <div className="hb-home-recent-top">
                      <span className={`hb-badge ${st.cls}`}>{st.label}</span>
                      <span className="hb-home-recent-ver">
                        {group.length > 1 ? `V${latest.revision || 1} · 共 ${group.length} 版` : `V${latest.revision || 1}`}
                      </span>
                    </div>
                    <h3>{title}</h3>
                    <div className="hb-home-recent-foot">
                      <span className="hb-home-recent-meta">{latest.kind === 'audit' ? '项目体检' : '产品方案'} · {fmtShortTime(latest.created)}</span>
                      {pendingQ > 0 && <span className="hb-home-pending-tag">待拍板 {pendingQ}</span>}
                    </div>
                  </button>
                  {!running && (
                    <div className="hb-home-recent-tools">
                      <button
                        type="button"
                        className="hb-e1-mini-btn"
                        aria-label={`重命名「${title}」`}
                        title="重命名"
                        onClick={() => onRenameGroup?.(latest, group)}
                      >
                        <IconPencil size={14} stroke={1.75} className="hb-icon" />
                      </button>
                      <button
                        type="button"
                        className="hb-e1-mini-btn is-danger"
                        aria-label={`删除「${title}」`}
                        title="删除"
                        onClick={() => onDeleteGroup?.(latest, group)}
                      >
                        <IconTrash size={14} stroke={1.75} className="hb-icon" />
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        </section>
      )}

      {/* Saved Draft Ideas */}
      <SavedIdeas
        ideas={ideas}
        onUse={(doc) => onStartCreate('direct', { prefill: doc })}
        onRemove={removeIdea}
        onRun={quickRun}
        disabled={runDisabled}
        pending={pending}
        mock={false}
      />

      {/* Curated Example Templates */}
      <Examples
        onUse={(doc) => onStartCreate('direct', { prefill: doc })}
        onRun={quickRun}
        disabled={runDisabled}
        pending={pending}
        mock={false}
      />
    </div>
  )
}
