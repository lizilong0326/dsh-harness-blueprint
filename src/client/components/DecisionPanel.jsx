import React, { useEffect, useMemo, useRef, useState } from 'react'
import { IconBulb, IconCheck, IconPlus, IconX } from '@tabler/icons-react'
import { saveSampleDraft } from '../studio.js'
import { apiPost } from '../api.js'
import {
  addSuggestion, answerLimit, classifyQuestions, decisionPayload, decisionQuestions, notesLimit,
  readPlayFeedback, readReply, referenceAnswer, replyKey, savePlayFeedback, saveReply,
} from '../decisions.js'
import { ArrowRightIcon, CheckIcon, ChevronDownIcon } from './Icons.jsx'

const PLAN_EDITS = [
  ['精简第一版', '第一版只保留完成核心任务必需的功能，把可选功能留到以后。'],
  ['补充验收标准', '请用具体的输入和预期结果，说明每一步怎么验收。'],
  ['明确人工确认', '发送、删除或修改外部数据前，先展示操作内容，等用户确认。'],
]
const AUDIT_EDITS = [
  ['检查操作权限', '请重点检查写入、删除和发送操作是否有权限校验和人工确认。'],
  ['检查失败恢复', '任务中断后需要支持从上次完成的步骤继续，并避免重复执行。'],
]

function Questions({ task, answers, update, focusKey, count, children, onOpenQuestions, onBack, hideBackLink = false }) {
  const dedicated = Boolean(focusKey)
  const { userQuestions: questions, devQuestions } = useMemo(() => classifyQuestions(task), [task])
  const [current, setCurrent] = useState(null)
  const [filter, setFilter] = useState('')
  const [list, setList] = useState(false)
  const [reference, setReference] = useState(false)
  const [thinking, setThinking] = useState(false)
  const [thinkResult, setThinkResult] = useState(null) // { qid, reply, options }
  const [thinkError, setThinkError] = useState('')
  const [skips, setSkips] = useState({})
  const [undo, setUndo] = useState({})
  const [confirm, setConfirm] = useState(false)
  const heading = useRef(null)
  const editor = useRef(null)
  const indexRef = useRef(null)
  const thinkSeqRef = useRef(0)

  useEffect(() => {
    if (list) indexRef.current?.parentElement?.scrollIntoView({ block: 'nearest' })
  }, [list])

  const answered = (q) => Boolean(answers[q.id]?.trim())
  const answeredUserCount = questions.filter(answered).length
  const first = questions.find((q) => !answered(q) && !skips[q.id]) || questions.find((q) => !answered(q)) || questions[0]
  const visible = questions.filter((q) => !filter || (filter === 'priority' ? q.priority : q.category === filter))
  const index = visible.findIndex((q) => q.id === current)
  const q = visible[index]
  const value = answers[current] || ''
  const previous = undo[current]
  const suggestion = q && reference ? referenceAnswer(task, q) : null
  const proposed = suggestion && addSuggestion(value, suggestion.answer, answerLimit)

  function open(id, showList = false, seeAnswer = dedicated) {
    setCurrent(id)
    setList(showList)
    setReference(seeAnswer)
    setConfirm(false)
    setThinkError('')
  }

  useEffect(() => {
    setFilter('')
    if (focusKey && first) {
      open(questions.find((item) => item.id === focusKey.id)?.id || first.id)
    } else open(null)
  }, [focusKey])

  useEffect(() => {
    if (current && !list) {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'nearest' })
      const active = indexRef.current?.querySelector('[aria-current]')
      if (active) {
        const parent = indexRef.current
        const rect = active.getBoundingClientRect()
        const box = parent.getBoundingClientRect()
        if (rect.bottom > box.bottom) parent.scrollTop += rect.bottom - box.bottom + 6
        else if (rect.top < box.top) parent.scrollTop += rect.top - box.top - 6
      }
    }
  }, [current, list, focusKey])

  function next(skip) {
    if (skip) setSkips((s) => ({ ...s, [current]: true }))
    open(visible[index + 1]?.id || null)
  }

  function adoptText(chosen) {
    const nextVal = addSuggestion(value, chosen, answerLimit)
    if (value === nextVal) return
    setUndo((prev) => ({ ...prev, [current]: { before: value, after: nextVal } }))
    update(current, nextVal)
    setReference(false)
    setConfirm(false)
    editor.current?.focus()
  }

  function adopt() {
    if (suggestion?.answer) adoptText(suggestion.answer)
  }

  async function askHelp(targetQ = q) {
    if (!targetQ || thinking) return
    const seq = ++thinkSeqRef.current
    setThinking(true)
    setThinkError('')
    try {
      const res = await apiPost('/tasks/' + encodeURIComponent(task.id) + '/questions/suggest', {
        question: targetQ.text || targetQ.original,
      })
      if (seq !== thinkSeqRef.current) return
      setThinkResult({ qid: targetQ.id, reply: res.reply || '', options: Array.isArray(res.options) ? res.options : [] })
    } catch (err) {
      if (seq !== thinkSeqRef.current) return
      setThinkError(err.message || '暂时无法生成建议，请稍后再试。')
    } finally {
      if (seq === thinkSeqRef.current) setThinking(false)
    }
  }

  function restore() {
    if (value !== previous.after && !confirm) return setConfirm(true)
    update(current, previous.before)
    setUndo((prev) => ({ ...prev, [current]: null }))
    setConfirm(false)
    editor.current?.focus()
  }

  const devSection = (devQuestions.length > 0 || task?.result?.design?.tech_stack_and_deployment) && (
    <details className="hb-v2-dev-group">
      <summary>
        研发接口与实现说明{devQuestions.length > 0 ? `（含 ${devQuestions.length} 项技术待定，业务方可读可跳过）` : '（折叠技术细节）'}
      </summary>
      {task?.result?.design?.tech_stack_and_deployment && (
        <p className="hb-e1-dev-stack">技术与部署建议：{task.result.design.tech_stack_and_deployment}</p>
      )}
      {devQuestions.length > 0 && (
        <ul>
          {devQuestions.map((dq) => (
            <li key={dq.id}>{dq.text}</li>
          ))}
        </ul>
      )}
    </details>
  )

  if (!first) {
    return (
      <div className="hb-dec-compact">
        <div className="hb-dec-content">
          {devQuestions.length > 0 && (
            <section className="hb-dec-questions" aria-label="待你确认的业务事项">
              <div className="hb-dec-line">
                <h2>待你拍板的业务事项</h2>
                <span className="hb-dec-muted" role="status">业务待定 0 项</span>
              </div>
              <p className="hb-dec-muted" style={{ margin: '6px 0 8px' }}>
                业务侧已无待确认问题。下方可补充新的修改意见或调整试玩反馈后升级新版；剩余技术细节已归入研发清单。
              </p>
              {devSection}
            </section>
          )}
          {children}
        </div>
      </div>
    )
  }

  const chooser = (
    <div className="hb-dec-catalog">
      <div className="hb-dec-line">
        <h2>问题清单</h2>
        <select
          className="hb-dec-filter"
          aria-label="筛选待确认问题"
          value={filter}
          onChange={(e) => {
            const key = e.target.value
            setFilter(key)
            const group = questions.filter((item) => !key || (key === 'priority' ? item.priority : item.category === key))
            if (group.length) open((group.find((item) => !answered(item)) || group[0]).id, list)
          }}
        >
          <option value="">全部题目</option>
          {questions.some((item) => item.priority) && <option value="priority">优先确认</option>}
          {[...new Set(questions.map((item) => item.category))].map((cat) => <option key={cat} value={cat}>{cat}</option>)}
        </select>
      </div>
      <p className="hb-dec-muted">只回答想确定的部分，其余题目可以跳过。</p>
      <progress value={answeredUserCount} max={questions.length} aria-label="已填草稿题数" />
      <div className="hb-dec-list" ref={indexRef}>
        {visible.map((item, i) => (
          <button
            key={item.id}
            type="button"
            className="hb-dec-item"
            aria-current={item.id === current ? 'true' : undefined}
            onClick={() => open(item.id)}
          >
            <span>{String(i + 1).padStart(2, '0')}</span>
            <span>{item.text}</span>
            {answered(item)
              ? <span className="hb-dec-done"><CheckIcon />已填草稿</span>
              : <span>{skips[item.id] ? '已跳过' : item.priority ? '优先' : item.category}</span>}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div className={dedicated ? 'hb-dec-workspace' + (list ? ' is-list' : '') : 'hb-dec-compact'}>
      {dedicated && chooser}
      <div className="hb-dec-content">
        <section className="hb-dec-questions" aria-label="待你确认的业务事项">
          <div className="hb-dec-line">
            <h2>待你拍板的业务事项</h2>
            <span className="hb-dec-muted" role="status">已填草稿 {answeredUserCount} / {questions.length}（提交生成新版后生效）</span>
            {dedicated
              ? (!hideBackLink && <button type="button" className="hb-dec-link" onClick={onBack}>返回概览</button>)
              : q && <button type="button" className="hb-dec-link" onClick={() => open(null)}>收起</button>}
          </div>
          {!q ? (
            <>
              <div className="hb-e1-q-cards">
                {questions.slice(0, 3).map((item) => {
                  const isAns = answered(item)
                  return (
                    <div key={item.id} className={`hb-e1-q-card ${isAns ? 'is-answered' : ''}`}>
                      <button
                        type="button"
                        className="hb-e1-q-card-body"
                        onClick={() => { setFilter(''); open(item.id) }}
                      >
                        <span className="hb-e1-q-tag">
                          {isAns ? '已填草稿' : item.priority ? '优先拍板' : item.category}
                        </span>
                        <strong>{item.text}</strong>
                      </button>
                      <div className="hb-e1-q-card-foot">
                        <button
                          type="button"
                          className="hb-e1-think-btn"
                          onClick={() => {
                            setFilter('')
                            open(item.id, false, false)
                            if (!isAns) askHelp(item)
                          }}
                        >
                          <IconBulb size={14} stroke={1.75} className="hb-icon" />{isAns ? '修改草稿' : '帮我想想'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="hb-dec-line" style={{ marginTop: 10 }}>
                <button type="button" className="hb-dec-reference" onClick={() => { setFilter(''); open(first.id, false, true) }}>
                  查看参考答案<ChevronDownIcon className="hb-dec-chev" />
                </button>
                <button type="button" className="hb-dec-list-toggle" onClick={() => onOpenQuestions(first.id)}>
                  {dedicated ? '继续答题' : `查看全部 ${questions.length} 项`} <ArrowRightIcon size={14} />
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="hb-dec-line hb-dec-nav">
                {dedicated && <span className="hb-dec-number">第 {index + 1} / {visible.length} 题</span>}
                <button
                  type="button"
                  className="hb-dec-list-toggle"
                  aria-expanded={list}
                  onClick={() => setList(!list)}
                >
                  {list ? '返回答题' : (filter === 'priority' ? '优先' : filter || '全部') + ' ' + (index + 1) + '/' + visible.length}
                  <ChevronDownIcon className="hb-dec-chev" />
                </button>
                <span className="hb-dec-muted">{q.category}{q.priority ? ' · 建议优先' : ''}{answered(q) ? ' · 已填草稿' : skips[current] ? ' · 已跳过' : ''}</span>
              </div>
              {list && !dedicated ? chooser : (
                <>
                  <h3 key={current + '-heading'} id={'hb-question-' + current} ref={heading} tabIndex={-1} className="hb-dec-question">
                    {q.text}
                  </h3>
                  {q.original !== q.text && (
                    <details className="hb-dec-original" key={current + '-source'}>
                      <summary>查看原题</summary>
                      <p>{q.original}</p>
                    </details>
                  )}
                  <label className="hb-dec-answer-label" htmlFor={'hb-q-' + current}>我的回答</label>
                  <textarea
                    key={current}
                    ref={editor}
                    className="hb-dec-answer"
                    id={'hb-q-' + current}
                    aria-describedby={'hb-question-' + current}
                    maxLength={answerLimit}
                    rows={3}
                    value={value}
                    placeholder="写下你的回答，或看看参考答案。"
                    onChange={(e) => { update(current, e.target.value); setConfirm(false) }}
                  />
                  <div className="hb-dec-line">
                    <button
                      type="button"
                      className="hb-dec-reference"
                      aria-expanded={reference}
                      onClick={() => setReference(!reference)}
                    >
                      {reference ? '收起参考答案' : '查看参考答案'}<ChevronDownIcon className="hb-dec-chev" />
                    </button>
                    <button type="button" className="hb-dec-reference" disabled={thinking} onClick={() => askHelp(q)}>
                      <IconBulb size={14} stroke={1.75} className="hb-icon" />{thinking ? '正在帮你想…' : '帮我想想'}
                    </button>
                    {previous && !confirm && <button type="button" className="hb-dec-undo" onClick={restore}>撤销采用</button>}
                  </div>
                  {thinkError && <p className="hb-dec-error" role="alert">{thinkError}</p>}
                  {thinkResult?.qid === current && (
                    <div className="hb-v2-suggest-box">
                      <div className="hb-v2-suggest-head">
                        <span>AI 思路参考 · 选中后可修改</span>
                        <button type="button" className="hb-dec-link" onClick={() => setThinkResult(null)}>收起</button>
                      </div>
                      {thinkResult.options.length > 0 ? (
                        thinkResult.options.map((opt) => {
                          const optNext = addSuggestion(value, opt.answer, answerLimit)
                          const alreadyIn = value.includes(opt.answer)
                          const optDisabled = value === optNext
                          const action = alreadyIn ? '已填入' : optDisabled ? '超出字数上限' : value.trim() ? '追加' : '填入'
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              className="hb-v2-suggest-opt"
                              disabled={optDisabled}
                              title={alreadyIn ? '该建议已填入当前回答' : optDisabled ? '追加后会超出单题 8,000 字上限' : `点击${action}到回答`}
                              onClick={() => adoptText(opt.answer)}
                            >
                              <span className="hb-dec-option-text">
                                <strong>{opt.key}. {opt.answer}</strong>
                                {opt.tradeoff && <small>权衡：{opt.tradeoff}</small>}
                              </span>
                              <span className="hb-dec-option-action">
                                {alreadyIn ? <IconCheck size={14} stroke={1.75} className="hb-icon" /> : !optDisabled && <IconPlus size={14} stroke={1.75} className="hb-icon" />}
                                {action}
                              </span>
                            </button>
                          )
                        })
                      ) : (
                        <p style={{ margin: 0, fontSize: 13, whiteSpace: 'pre-wrap' }}>{thinkResult.reply}</p>
                      )}
                    </div>
                  )}
                  {confirm && (
                    <div className="hb-dec-confirm" role="group" aria-label="撤销采用">
                      <p>同时撤销采用后的编辑，恢复原回答？</p>
                      <div className="hb-dec-line">
                        <button type="button" onClick={() => setConfirm(false)}>保留编辑</button>
                        <button type="button" className="hb-dec-undo" onClick={restore}>恢复原回答</button>
                      </div>
                    </div>
                  )}
                  {reference && (
                    <div className="hb-dec-suggestion">
                      <p>{suggestion.answer}</p>
                      <p className="hb-dec-muted">{suggestion.basis}</p>
                      <div className="hb-dec-line">
                        <button type="button" className="hb-dec-adopt" disabled={value === proposed} onClick={adopt}>
                          {value.includes(suggestion.answer) ? '已填入' : value === proposed ? '追加后会超出字数上限' : value.trim() ? '追加到回答' : '采用参考答案'}
                        </button>
                        <span className="hb-dec-muted">仅供参考，不会自动提交</span>
                      </div>
                    </div>
                  )}
                  <div className="hb-dec-line hb-dec-pager">
                    <button type="button" className="hb-dec-prev" disabled={!index} onClick={() => open(visible[index - 1].id)}>上一题</button>
                    {!answered(q) && <button type="button" className="hb-dec-skip" onClick={() => next(true)}>跳过</button>}
                    <button type="button" className="hb-dec-next" onClick={() => next(false)}>
                      {index === visible.length - 1 ? '返回摘要' : '下一题'}<ArrowRightIcon size={14} />
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {devSection}
        </section>
        {children}
      </div>
    </div>
  )
}

export function DecisionPanel(props) {
  return <RevisionForm key={`${props.storageScopeKey || 'local'}:${props.task.id}`} {...props} />
}

function RevisionForm({
  task,
  storageScopeKey = 'local',
  onRefined,
  onNotify,
  extraNotes = '',
  playFeedback = [],
  onChangePlayFeedback,
  focusKey,
  onOpenQuestions,
  onBack,
  canRefine = true,
  hideBackLink = false,
}) {
  const audit = task.kind === 'audit'
  const notesRef = useRef(null)
  const pending = useRef(false)
  const [draft, setDraft] = useState(() => readReply(task, undefined, storageScopeKey))
  const [saved, setSaved] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [review, setReview] = useState(false)
  const questions = useMemo(() => decisionQuestions(task), [task])
  const { notes, answers } = draft
  const { body, count, ready, error } = decisionPayload(task, draft, extraNotes)

  useEffect(() => { if (!ready) setReview(false) }, [ready])
  const update = (id, value) => setDraft((prev) => ({ ...prev, answers: { ...prev.answers, [id]: value } }))
  useEffect(() => { setSaved(saveReply(task, draft, undefined, storageScopeKey)) }, [task.id, draft, storageScopeKey])
  useEffect(() => {
    if (focusKey && !task.questions?.length) notesRef.current?.focus()
  }, [focusKey])

  async function submit(event) {
    event.preventDefault()
    if (pending.current || !ready || !canRefine) return
    pending.current = true
    setSubmitting(true)
    const submittedKey = replyKey(task, storageScopeKey)
    const submittedSnapshot = JSON.stringify(draft)
    const submittedFeedback = [...playFeedback]
    try {
      const next = await apiPost('/tasks/' + encodeURIComponent(task.id) + '/refine', body)
      // Snapshot check: only clear localStorage if the user hasn't modified the draft in another tab while submitting
      try {
        const curRaw = localStorage.getItem(submittedKey)
        if (!curRaw || curRaw === submittedSnapshot) localStorage.removeItem(submittedKey)
      } catch { /* Storage may be unavailable. */ }
      // Preserve any trial feedback added in another tab during submission by removing only the submitted items
      const latestFeedback = readPlayFeedback(task, undefined, storageScopeKey)
      const toRemove = [...submittedFeedback]
      const remainingFeedback = latestFeedback.filter((item) => {
        const idx = toRemove.indexOf(item)
        if (idx !== -1) { toRemove.splice(idx, 1); return false }
        return true
      })
      savePlayFeedback(task, remainingFeedback, undefined, storageScopeKey)
      saveSampleDraft(task.id, '')
      if (!notesRef.current) return
      onRefined(next, remainingFeedback)
      onNotify('正在生成第 ' + next.revision + ' 版，旧版已保留。')
    } catch (err) {
      pending.current = false
      setSubmitting(false)
      onNotify(err.message, true)
    }
  }

  return (
    <form
      className="hb-dec-panel"
      onSubmit={submit}
      aria-busy={submitting}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && e.target.tagName === 'TEXTAREA') {
          e.preventDefault()
          e.currentTarget.requestSubmit()
        }
      }}
    >
      <fieldset disabled={submitting}>
        <Questions {...{ task, answers, update, focusKey, count, onOpenQuestions, onBack, hideBackLink }}>
          {playFeedback.length > 0 && (
            <div className="hb-v2-feedback-tray" style={{ marginTop: 14 }}>
              <div className="hb-v2-feedback-head">
                <span>已带入 {playFeedback.length} 条沙盒试玩意见（生成新版时将一并提交）</span>
                {onChangePlayFeedback && (
                  <button type="button" className="hb-dec-link" onClick={() => onChangePlayFeedback([])}>清空全部</button>
                )}
              </div>
              <ul>
                {playFeedback.map((item, idx) => (
                  <li key={idx}>
                    <span>{item}</span>
                    {onChangePlayFeedback && (
                      <button
                        type="button"
                        aria-label="移除这条试玩意见"
                        onClick={() => onChangePlayFeedback(playFeedback.filter((_, i) => i !== idx))}
                      >
                        <IconX size={13} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {canRefine && (
            <div className="hb-dec-edits">
              <h2><label htmlFor="hb-refine-notes">{audit ? '补充重点检查方向（选填）' : '补充新需求或修改意见（选填）'}</label></h2>
              <textarea
                ref={notesRef}
                id="hb-refine-notes"
                className="hb-dec-notes"
                maxLength={notesLimit}
                rows={3}
                value={notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder={audit ? '例如，检查重复提交会不会生成两张订单。' : '例如，先生成草稿，发给客户前让我确认。'}
              />
              <div className="hb-dec-quick-title">快捷追加到修改意见</div>
              <div className="hb-dec-quick hb-v2-quick-chips">
                {(audit ? AUDIT_EDITS : PLAN_EDITS).map(([label, text]) => {
                  const next = addSuggestion(notes, text, notesLimit)
                  return (
                    <button
                      type="button"
                      key={label}
                      title={text}
                      disabled={notes === next}
                      onClick={() => { setDraft({ ...draft, notes: next }); notesRef.current?.focus() }}
                    >
                      <IconPlus size={14} aria-hidden="true" />{label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          {extraNotes.trim() && playFeedback.length === 0 && (
            <details className="hb-dec-rules">
              <summary>已加入修改的规则</summary>
              <p>{extraNotes}</p>
            </details>
          )}
          {(!saved && (notes || count > 0)) && <p className="hb-dec-error" role="alert">本地草稿未能保存，离开前请复制内容。</p>}
          {error && <p className="hb-dec-error" role="alert">{error}</p>}
          {!canRefine ? (
            <p className="hb-dec-muted">原始材料不完整，回答只能在本机暂存。请新建蓝图并导入需求后再生成。</p>
          ) : (
            <div className={'hb-dec-footer' + (ready ? ' is-ready' : '')}>
              <button
                type="submit"
                className="hb-dec-submit"
                aria-keyshortcuts="Meta+Enter Control+Enter"
                title="⌘ / Ctrl + Enter"
                disabled={!ready || submitting}
              >
                {submitting ? '正在提交…' : '生成第 ' + ((task.revision || 1) + 1) + ' 版'}<ArrowRightIcon />
              </button>
              <div className="hb-dec-footer-meta">
                {ready && (
                  <button type="button" className="hb-dec-check" aria-expanded={review} onClick={() => setReview(!review)}>
                    {review ? '收起提交内容' : count ? '核对 ' + count + ' 个回答' + (body.notes ? '和修改要求' : '') : '核对修改要求'}
                    <ChevronDownIcon className="hb-dec-chev" />
                  </button>
                )}
                <p className="hb-dec-muted">
                  {task.mock ? '离线演示，不调用模型。' : audit ? '重新扫描项目并调用当前模型。' : '将调用当前模型。'}原版保留。
                </p>
              </div>
              {ready && review && (
                <div className="hb-dec-replies" role="region" aria-label="本次提交内容">
                  {questions.filter((q) => body.answers[q.id]).map((q) => (
                    <div key={q.id}>
                      <button type="button" onClick={() => { setReview(false); onOpenQuestions(q.id) }}>{q.text} <ArrowRightIcon size={14} /></button>
                      <p>{body.answers[q.id]}</p>
                    </div>
                  ))}
                  {body.notes && (
                    <div>
                      <button type="button" onClick={() => { setReview(false); notesRef.current?.focus() }}>修改要求 <ArrowRightIcon size={14} /></button>
                      <p>{body.notes}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Questions>
      </fieldset>
    </form>
  )
}
