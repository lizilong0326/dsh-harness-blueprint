import React, { useEffect, useRef, useState } from 'react'
import { IconArrowDownLeft, IconArrowRight, IconCheck, IconMessageCircle, IconPlus, IconRefresh, IconSparkles } from '@tabler/icons-react'
import { apiPost } from '../api.js'
import { addSuggestion } from '../decisions.js'
import { ChatComposer } from './ChatComposer.jsx'
import { Markdown } from './Markdown.jsx'

const OPENERS = [
  '想做一个帮产品团队每周整理竞品更新的助手',
  '想做一个内部售前知识库问答助手，答不上转人工',
  '想做一个能把会议录音自动整理成行动项并追踪进度的助手',
]
const SKIP_INTAKE = '不确定，先跳过'
const FINISH_INTAKE = '信息够了，帮我整理'

const MUST_HAVE_LABELS = [
  ['goal', '目标'],
  ['users', '谁会用'],
  ['core_loop', '核心流程'],
  ['boundaries', '操作边界'],
]

export function IntakeChat({ mock = false, disabled = false, onUseDraft, onGenerateDraft }) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [suggestions, setSuggestions] = useState([])
  const [coverage, setCoverage] = useState(null)
  const [suitabilityHint, setSuitabilityHint] = useState(null)
  const [draft, setDraft] = useState(null)
  const [parkedDraft, setParkedDraft] = useState(null) // Preserves manual edits when clicking "继续补充"
  const listRef = useRef(null)
  const inputRef = useRef(null)
  const sessionGenRef = useRef(0)
  const pinnedToBottomRef = useRef(true)
  const hasInput = Boolean(input.trim())
  const opening = messages.length === 0
  const canSkip = suggestions.includes(SKIP_INTAKE)
  const quickReplies = opening ? OPENERS : [...new Set(suggestions)].filter(
    (s) => s && s !== SKIP_INTAKE && s !== FINISH_INTAKE && s !== '整理草稿',
  )
  const FillIcon = hasInput ? IconPlus : IconArrowDownLeft

  useEffect(() => {
    pinnedToBottomRef.current = true
    const el = listRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    const raf = requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
    })
    return () => cancelAnimationFrame(raf)
  }, [messages, busy, draft, suggestions])

  useEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(() => {
      if (pinnedToBottomRef.current && listRef.current) {
        listRef.current.scrollTop = listRef.current.scrollHeight
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  function handleStreamScroll() {
    const el = listRef.current
    if (!el) return
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  useEffect(() => {
    if (!busy && !draft && (!opening || error)) inputRef.current?.focus()
  }, [busy, draft, opening, error])

  function fillReply(text) {
    setInput((prev) => addSuggestion(prev, text, Infinity))
    inputRef.current?.focusAfterFill()
  }

  async function sendTurn(text, forceDraft = false) {
    const clean = String(text || '').trim()
    if (busy || disabled) return
    if (!clean && !forceDraft) return

    const gen = sessionGenRef.current
    const priorDraftPrefix = parkedDraft?.idea?.trim()
      ? `（我此前手动调整过的需求草稿如下，请在此基础上继续补充与合并：\n名称：${parkedDraft.name || '未命名'}\n${parkedDraft.idea.trim()}\n）\n\n`
      : ''
    const outgoingMessages = [...messages]
    if (clean) {
      outgoingMessages.push({ role: 'user', text: priorDraftPrefix ? `${priorDraftPrefix}${clean}` : clean })
    } else if (priorDraftPrefix) {
      outgoingMessages.push({ role: 'user', text: `${priorDraftPrefix}请结合以上微调草稿直接整理最终需求草稿。` })
    }

    if (clean) {
      setMessages((prev) => [...prev, { role: 'user', text: clean }])
      setInput('')
    }
    setBusy(true)
    setError('')
    try {
      const res = await apiPost('/intake/turn', {
        messages: outgoingMessages,
        mock,
        forceDraft,
      })
      if (gen !== sessionGenRef.current) return
      setMessages((prev) => [...prev, { role: 'assistant', text: res.reply }])
      if (res.coverage) setCoverage(res.coverage)
      if (res.suitabilityHint) setSuitabilityHint(res.suitabilityHint)
      if (res.action === 'draft' && res.draft) {
        setDraft({ name: res.draft.name || '', idea: res.draft.idea || '' })
        setParkedDraft(null)
        setSuggestions([])
      } else {
        setSuggestions(Array.isArray(res.suggestions) ? res.suggestions : [])
      }
    } catch (err) {
      if (gen !== sessionGenRef.current) return
      // Restore the pre-send snapshot, including whitespace and the original quick replies.
      setMessages(messages)
      setInput(input)
      setError(err.message || '对话澄清暂时不可用，请重试或切换直接输入。')
    } finally {
      if (gen === sessionGenRef.current) setBusy(false)
    }
  }

  function reset() {
    sessionGenRef.current += 1
    setMessages([])
    setInput('')
    setBusy(false)
    setSuggestions([])
    setCoverage(null)
    setSuitabilityHint(null)
    setDraft(null)
    setParkedDraft(null)
    setError('')
  }

  function continueEditing() {
    if (draft) setParkedDraft(draft)
    setDraft(null)
  }

  return (
    <div className="hb-v2-intake">
      <div className="hb-v2-intake-head">
        <div className="hb-v2-intake-intro">
          <IconMessageCircle size={16} stroke={1.75} className="hb-icon" />
          <span>用 <span className="hb-nowrap">2–6 轮对话</span>，把想法整理成需求草稿</span>
        </div>
        <div className="hb-v2-coverage">
          {MUST_HAVE_LABELS.map(([key, label]) => {
            const st = coverage?.status?.[key]
            const done = st === '已说明' || st === '用户不确定'
            return (
              <span key={key} className={`hb-v2-cov-pill ${done ? 'is-done' : ''}`} title={st || '待补充'}>
                {done && <IconCheck size={12} stroke={2} className="hb-icon" />}
                {label}
              </span>
            )
          })}
          {messages.length > 0 && (
            <button type="button" className="hb-v2-icon-btn" title="重新开始对话" onClick={reset}>
              <IconRefresh size={14} stroke={1.75} className="hb-icon" />重来
            </button>
          )}
        </div>
      </div>

      {suitabilityHint && (
        <div className="hb-v2-hint-banner">
          <IconSparkles size={14} stroke={1.75} className="hb-icon" />
          <span>{suitabilityHint.text}</span>
        </div>
      )}

      {parkedDraft && !draft && (
        <div className="hb-insert-note" role="status">
          <span>已保留你刚才微调的草稿，继续发送新消息会自动合并。</span>
          <button type="button" className="hb-link" disabled={busy} onClick={() => { setDraft(parkedDraft); setParkedDraft(null) }}>
            恢复草稿卡片
          </button>
        </div>
      )}

      <div
        ref={listRef}
        className={`hb-v2-chat-stream${opening ? ' is-empty' : ''}`}
        role="log"
        aria-live="polite"
        onScroll={handleStreamScroll}
      >
        {opening ? (
          <div className="hb-v2-chat-welcome">
            <span className="hb-v2-chat-welcome-icon" aria-hidden="true">
              <IconSparkles size={20} stroke={1.75} className="hb-icon" />
            </span>
            <p className="hb-v2-chat-empty">先说说，你想帮谁解决什么问题？</p>
            <p className="hb-v2-chat-welcome-sub">随便聊几句，我会逐步帮你厘清目标、使用人、核心流程和操作边界。</p>
          </div>
        ) : (
          messages.map((m, idx) => (
            <div key={idx} className={`hb-v2-bubble is-${m.role}`}>
              <div className="hb-v2-bubble-body">
                {m.role === 'assistant' ? <Markdown source={m.text} /> : m.text}
              </div>
            </div>
          ))
        )}
        {busy && (
          <div className="hb-v2-bubble is-assistant is-loading">
            <div className="hb-v2-bubble-body">正在思考下一个最关键的问题…</div>
          </div>
        )}
      </div>

      {draft ? (
        <div className="hb-v2-draft-card">
          <header>
            <strong>已整理出需求草稿（可直接微调）</strong>
            <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={continueEditing}>继续补充</button>
          </header>
          <input
            type="text"
            className="hb-input"
            value={draft.name}
            maxLength={100}
            aria-label="产品名称"
            placeholder="产品名称"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <textarea
            className="hb-textarea"
            rows={5}
            value={draft.idea}
            aria-label="整理后的需求草稿"
            onChange={(e) => setDraft({ ...draft, idea: e.target.value })}
          />
          <div className="hb-v2-draft-actions">
            <button
              type="button"
              className="hb-btn"
              onClick={() => onUseDraft?.({ title: draft.name, input: draft.idea })}
            >
              填入编辑器细改
            </button>
            <button
              type="button"
              className="hb-btn hb-btn-primary"
              disabled={disabled || !draft.idea.trim()}
              onClick={() => onGenerateDraft?.({ title: draft.name, input: draft.idea })}
            >
              确认草稿，立即生成蓝图 <IconArrowRight size={16} stroke={1.75} className="hb-icon" />
            </button>
          </div>
        </div>
      ) : (
        <div className="hb-v2-intake-bottom">
          {quickReplies.length > 0 && (
            <div className="hb-v2-quick-section">
              <div className="hb-v2-quick-title">
                <IconSparkles size={14} stroke={1.75} className="hb-icon" />
                <strong>{opening ? '开场示例' : '快捷回答'}</strong>
                <span>· 点击填入，可修改</span>
              </div>
              <div className={`hb-v2-quick-chips${opening ? ' is-opening' : ''}`}>
                {quickReplies.map((text) => (
                  <button
                    key={text}
                    type="button"
                    className={text.length > 16 ? 'is-long' : undefined}
                    disabled={busy || disabled}
                    onClick={() => fillReply(text)}
                  >
                    <span>{text}</span>
                    <FillIcon size={14} stroke={1.75} className="hb-icon" />
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.length >= 2 && (
            <div className="hb-v2-intake-actions">
              {canSkip && (
                <>
                  <button
                    type="button"
                    className="hb-btn hb-btn-ghost hb-btn-sm"
                    disabled={busy || disabled || hasInput}
                    onClick={() => sendTurn(SKIP_INTAKE)}
                  >
                    跳过本题
                  </button>
                  {hasInput && <small>请先发送或清空输入，再跳过本题。</small>}
                </>
              )}
              <button
                type="button"
                className="hb-btn hb-btn-sm"
                disabled={busy || disabled}
                onClick={() => sendTurn(input, true)}
              >
                {hasInput ? '发送并整理草稿' : '整理草稿'}
              </button>
            </div>
          )}
          {error && <p className="hb-start-error" role="alert">{error}</p>}
          <ChatComposer
            ref={inputRef}
            value={input}
            onChange={setInput}
            onSend={sendTurn}
            sending={busy}
            disabled={disabled}
            placeholder={opening ? '写下你的产品想法…' : '写下你的回答或补充想法…'}
          />
        </div>
      )}
    </div>
  )
}
