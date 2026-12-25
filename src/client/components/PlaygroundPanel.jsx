import React, { useEffect, useRef, useState } from 'react'
import {
  IconAlertCircle,
  IconArrowRight,
  IconChevronDown,
  IconFlag,
  IconLock,
  IconPlayerPlay,
  IconRefresh,
  IconShieldCheck,
  IconTool,
  IconX,
} from '@tabler/icons-react'
import { apiGet, apiPost } from '../api.js'
import { ChatComposer } from './ChatComposer.jsx'
import { Markdown } from './Markdown.jsx'

const PERM_META = {
  allow: { label: '自动执行', cls: 'is-allow' },
  ask: { label: '人工确认', cls: 'is-ask' },
  deny: { label: '红线禁止', cls: 'is-deny' },
}

function toolHumanLabel(tool) {
  const candidates = [tool?.label, tool?.description, tool?.side_effect, tool?.output]
  for (const raw of candidates) {
    const s = String(raw || '').trim()
    if (!s || /^(无|无副作用|只读|只读操作|none|-)$/i.test(s)) continue
    if (/^[a-z0-9_.\-/]+$/i.test(s)) continue
    const clean = s.replace(/^[（(]?仅?只读[）)]?[：:，,\s]*/, '').replace(/[。；;]+$/, '')
    if (clean) return clean.length > 18 ? `${clean.slice(0, 17)}…` : clean
  }
  return ''
}

function StepCard({ step, toolLabelMap }) {
  if (step.kind === 'blocked') {
    return (
      <div className="hb-v2-play-step is-blocked">
        <span className="hb-v2-play-step-badge"><IconLock size={14} stroke={1.75} className="hb-icon" /> 红线拦下（代码强制）</span>
        <p>{step.rule}</p>
      </div>
    )
  }
  if (step.kind === 'ask_owner') {
    return (
      <div className="hb-v2-play-step is-ask">
        <span className="hb-v2-play-step-badge"><IconShieldCheck size={14} stroke={1.75} className="hb-icon" /> 等待「{step.who || '负责人'}」确认</span>
        <p>{step.action}</p>
      </div>
    )
  }
  const friendly = toolLabelMap?.get(step.tool)
  return (
    <div className="hb-v2-play-step is-tool">
      <span className="hb-v2-play-step-badge">
        <IconTool size={14} stroke={1.75} className="hb-icon" /> 模拟调用 {friendly ? `${friendly} ` : ''}<code>{step.tool}</code>
      </span>
      {step.input && <small>输入：{step.input}</small>}
      {step.result && <p>模拟结果：{step.result}</p>}
    </div>
  )
}

export function PlaygroundPanel({ task, canRefine = true, feedbackList = [], onChangeFeedback, onApplyFeedback, onNotify }) {
  const [intro, setIntro] = useState(null)
  const [loadingIntro, setLoadingIntro] = useState(true)
  const [introError, setIntroError] = useState('')
  const [turns, setTurns] = useState([]) // [{ role: 'user'|'assistant', text, steps?: [], id }]
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [flagTurnId, setFlagTurnId] = useState(null)
  const [flagNote, setFlagNote] = useState('')
  const [toolsOpen, setToolsOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const streamRef = useRef(null)
  const composerRef = useRef(null)
  const sessionGenRef = useRef(0)
  const pinnedToBottomRef = useRef(true)

  useEffect(() => {
    let live = true
    setLoadingIntro(true)
    setIntroError('')
    setToolsOpen(false)
    setFeedbackOpen(false)
    clearConversation()
    setInput('')
    apiGet(`/tasks/${encodeURIComponent(task.id)}/play/intro`)
      .then((res) => { if (live) setIntro(res) })
      .catch((err) => { if (live) setIntroError(err.message || '暂时无法初始化试玩环境。') })
      .finally(() => { if (live) setLoadingIntro(false) })
    return () => { live = false }
  }, [task.id])

  useEffect(() => {
    pinnedToBottomRef.current = true
    const el = streamRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    const raf = requestAnimationFrame(() => {
      if (streamRef.current) streamRef.current.scrollTop = streamRef.current.scrollHeight
    })
    return () => cancelAnimationFrame(raf)
  }, [turns, sending])

  useEffect(() => {
    if (!flagTurnId || !streamRef.current) return undefined
    const raf = requestAnimationFrame(() => {
      const box = streamRef.current?.querySelector('.hb-v2-flag-box')
      if (box && typeof box.scrollIntoView === 'function') {
        box.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [flagTurnId])

  useEffect(() => {
    const el = streamRef.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(() => {
      if (pinnedToBottomRef.current && streamRef.current) {
        streamRef.current.scrollTop = streamRef.current.scrollHeight
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [turns.length > 0])

  useEffect(() => {
    if (!sending && turns.length > 0 && !flagTurnId) {
      composerRef.current?.focus()
    }
  }, [sending])

  function handleStreamScroll() {
    const el = streamRef.current
    if (!el) return
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  function clearConversation() {
    sessionGenRef.current += 1
    setTurns([])
    setSending(false)
    setFlagTurnId(null)
    setFlagNote('')
  }

  async function send(rawText) {
    const text = String(rawText || '').trim()
    if (!text || sending) return
    const gen = sessionGenRef.current
    const userTurn = { id: `u-${Date.now()}`, role: 'user', text }
    const nextTurns = [...turns, userTurn]
    setTurns(nextTurns)
    setInput('')
    setSending(true)

    const wireMessages = nextTurns.map((t) => {
      if (t.role === 'user') return { role: 'user', text: t.text }
      const stepLines = (t.steps || []).map((s) => s.wire).filter(Boolean)
      return { role: 'assistant', text: [...stepLines, t.text].filter(Boolean).join('\n') }
    })

    try {
      const res = await apiPost(`/tasks/${encodeURIComponent(task.id)}/play/turn`, {
        messages: wireMessages,
      })
      if (gen !== sessionGenRef.current) return
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.reply || '',
          steps: Array.isArray(res.steps) ? res.steps : [],
          usedToolsApi: Boolean(res.usedToolsApi),
        },
      ])
    } catch (err) {
      if (gen !== sessionGenRef.current) return
      onNotify?.(err.message || '试玩调用失败，请重试。', true)
      setTurns((prev) => prev.slice(0, -1))
      setInput(rawText)
    } finally {
      if (gen === sessionGenRef.current) setSending(false)
    }
  }

  function saveFlag(turn) {
    if (!canRefine) return
    const clean = flagNote.trim()
    if (!clean) return
    const summary = `【试玩发现】面对模拟回复「${(turn.text || '').slice(0, 36)}…」希望调整为：${clean}`
    onChangeFeedback?.([...feedbackList, summary])
    setFlagTurnId(null)
    setFlagNote('')
    onNotify?.('已记入修订清单，并已保存在本地草稿中。')
  }

  if (loadingIntro) {
    return (
      <section className="hb-v2-play-card">
        <div className="hb-empty">正在按当前蓝图的提示词与工具权限初始化试玩沙盒…</div>
      </section>
    )
  }

  if (introError) {
    return (
      <section className="hb-v2-play-card">
        <div className="hb-banner is-err">{introError}</div>
      </section>
    )
  }

  const tools = intro?.tools || task?.result?.design?.tool_list || []
  const toolLabelMap = new Map(tools.map((t) => [t.name, toolHumanLabel(t)]))
  const scenarios = intro?.scenarios || []
  const role = intro?.role || '产品使用者'
  const hasInput = Boolean(input.trim())
  const askCount = tools.filter((t) => t.permission === 'ask').length
  const denyCount = tools.filter((t) => t.permission === 'deny').length

  return (
    <section className="hb-v2-play-card" aria-label="方案交互试玩沙盒">
      <header className="hb-v2-play-head">
        <div className="hb-v2-play-title-group">
          <div className="hb-v2-play-title-row">
            <h2>扮演「{role}」试玩</h2>
            {task.mock && <span className="hb-badge is-muted">离线演示</span>}
          </div>
          <p>
            按当前蓝图提示词与权限运行：查资料由模型模拟，
            <strong>
              <span className="hb-nowrap">人工确认（ask）</span>与<span className="hb-nowrap">红线禁止（deny）</span>由代码强制拦截
            </strong>。
          </p>
        </div>
        <div className="hb-v2-play-head-actions">
          {tools.length > 0 && (
            <button
              type="button"
              className={`hb-v2-tools-toggle${toolsOpen ? ' is-open' : ''}`}
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((v) => !v)}
              title="展开或收起已挂载的模拟工具及权限清单"
            >
              <IconTool size={14} stroke={1.75} className="hb-icon" />
              <span>已挂载工具 ({tools.length})</span>
              {(askCount > 0 || denyCount > 0) && (
                <em className="hb-v2-tools-guard">
                  {[askCount ? `${askCount} 确认` : '', denyCount ? `${denyCount} 禁` : ''].filter(Boolean).join('·')}
                </em>
              )}
              <IconChevronDown size={14} stroke={1.75} className="hb-icon hb-v2-tools-chev" />
            </button>
          )}
          {turns.length > 0 && (
            <button type="button" className="hb-btn hb-btn-sm" onClick={clearConversation}>
              <IconRefresh size={14} stroke={1.75} className="hb-icon" />清空对话
            </button>
          )}
        </div>
      </header>

      {/* Collapsible tool permission strip (collapsed by default to preserve chat reading area) */}
      {tools.length > 0 && toolsOpen && (
        <div className="hb-v2-play-tools">
          <div>
            {tools.map((t) => {
              const meta = PERM_META[t.permission] || { label: t.permission, cls: '' }
              const friendly = toolLabelMap.get(t.name)
              return (
                <span key={t.name} className={`hb-v2-tool-pill ${meta.cls}`} title={`${t.name} · ${t.side_effect || '无副作用'} · 权限 ${t.permission}`}>
                  {friendly ? <span>{friendly}</span> : <code>{t.name}</code>}
                  <em>{meta.label}</em>
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* Compact collapsible feedback tray */}
      {feedbackList.length > 0 && (
        <div className="hb-v2-feedback-tray">
          <div className="hb-v2-feedback-head">
            <span><IconFlag size={14} stroke={1.75} className="hb-icon" /> 已收集 {feedbackList.length} 条试玩修改意见</span>
            <div className="hb-v2-feedback-actions">
              <button
                type="button"
                className="hb-btn hb-btn-ghost hb-btn-sm"
                aria-expanded={feedbackOpen}
                onClick={() => setFeedbackOpen((v) => !v)}
              >
                {feedbackOpen ? '收起明细' : '查看明细'}
                <IconChevronDown size={14} stroke={1.75} className={`hb-icon hb-v2-tools-chev${feedbackOpen ? ' is-open' : ''}`} />
              </button>
              {canRefine && (
                <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={onApplyFeedback}>
                  带入修订，生成新版 <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
                </button>
              )}
            </div>
          </div>
          {feedbackOpen && (
            <ul>
              {feedbackList.map((item, idx) => (
                <li key={idx}>
                  <span>{item}</span>
                  <button
                    type="button"
                    aria-label="移除该条反馈"
                    onClick={() => onChangeFeedback?.(feedbackList.filter((_, i) => i !== idx))}
                  >
                    <IconX size={14} stroke={1.75} className="hb-icon" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {turns.length === 0 ? (
        <div className="hb-v2-play-starters">
          <div className="hb-v2-play-starters-inner">
            {scenarios.length > 0 ? (
              <>
                <div className="hb-v2-quick-title">
                  <IconPlayerPlay size={14} stroke={1.75} className="hb-icon" />
                  <strong>选择一个场景，立即试玩</strong>
                  {hasInput && <span role="status">请先发送或清空输入，再选场景。</span>}
                </div>
                <div className="hb-v2-starter-grid">
                  {scenarios.map((sc, i) => (
                    <button key={i} type="button" disabled={sending || hasInput} onClick={() => send(sc)}>
                      <span>场景 {i + 1}</span>
                      <strong>{sc}</strong>
                      <span className="hb-v2-starter-action"><IconPlayerPlay size={14} stroke={1.75} className="hb-icon" />立即试玩</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>在下方输入一条请求，看看方案会怎么回应。</p>
            )}
          </div>
        </div>
      ) : (
        <div ref={streamRef} className="hb-v2-play-stream" role="log" aria-live="polite" onScroll={handleStreamScroll}>
          {turns.map((turn) => (
            <div key={turn.id} className={`hb-v2-play-msg is-${turn.role}`}>
              {turn.role === 'assistant' && turn.steps?.length > 0 && (
                <div className="hb-v2-play-steps">
                  {turn.steps.map((s, idx) => <StepCard key={idx} step={s} toolLabelMap={toolLabelMap} />)}
                </div>
              )}
              {turn.role === 'assistant' && (!turn.steps || turn.steps.length === 0) && (
                <div className="hb-v2-play-direct-tag">直接回答（未调用工具）</div>
              )}
              <div className="hb-v2-play-bubble">
                {turn.role === 'assistant' ? <Markdown source={turn.text} /> : <p>{turn.text}</p>}
              </div>
              {turn.role === 'assistant' && (
                <div className="hb-v2-play-foot">
                  <button
                    type="button"
                    className="hb-v2-flag-btn"
                    disabled={!canRefine}
                    aria-expanded={canRefine && flagTurnId === turn.id}
                    title={canRefine ? '记录问题并带入下一版修订' : '原始材料不完整，暂无法基于本版生成修订版'}
                    onClick={() => {
                      setFlagTurnId(flagTurnId === turn.id ? null : turn.id)
                      setFlagNote('')
                    }}
                  >
                    <IconAlertCircle size={14} stroke={1.75} className="hb-icon" />{canRefine ? '这里不对，记入修订' : '本版材料不完整，无法直接修订'}
                  </button>
                  {turn.usedToolsApi && <small>实时工具调用模式</small>}
                </div>
              )}
              {canRefine && flagTurnId === turn.id && (
                <div className="hb-v2-flag-box">
                  <label htmlFor={`hb-flag-${turn.id}`}>
                    <IconFlag size={14} stroke={1.75} className="hb-icon" />修订意见 · 仅记入修改清单
                  </label>
                  <textarea
                    id={`hb-flag-${turn.id}`}
                    rows={2}
                    value={flagNote}
                    autoFocus
                    placeholder="希望这条回复怎么改？"
                    onChange={(e) => setFlagNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return
                      e.stopPropagation()
                      if (e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                      e.preventDefault()
                      if (!e.repeat) saveFlag(turn)
                    }}
                  />
                  <div className="hb-v2-flag-actions">
                    <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={() => { setFlagTurnId(null); setFlagNote('') }}>取消</button>
                    <button type="button" className="hb-btn hb-btn-sm" disabled={!flagNote.trim()} onClick={() => saveFlag(turn)}>
                      记入修订
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {sending && (
            <div className="hb-v2-play-msg is-assistant">
              <div className="hb-v2-play-bubble is-loading">正在按方案推导动作与回复…</div>
            </div>
          )}
        </div>
      )}

      <ChatComposer
        ref={composerRef}
        value={input}
        onChange={setInput}
        onSend={send}
        sending={sending}
        placeholder="输入想试玩的请求…"
        hint={<>扮演「{role}」 · 括号内写旁白<span className="hb-v2-hint-example">，如（现在是周一早上）</span></>}
      />
    </section>
  )
}
