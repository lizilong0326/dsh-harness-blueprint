import React, { useEffect, useState } from 'react'
import { IconArrowLeft, IconArrowRight, IconFileDiff, IconCheck } from '@tabler/icons-react'
import { apiGet } from '../api.js'
import { compareTasks } from '../studio.js'

function Changes({ entries, previous, current }) {
  return (
    <div className="hb-delta-list">
      {entries.map((field) => (
        <article key={field.key}>
          <h3>{field.key}</h3>
          <div>
            <div><small>第 {previous} 版</small><p>{field.before || '未列出'}</p></div>
            <IconArrowRight size={16} stroke={1.75} className="hb-icon" />
            <div><small>第 {current} 版</small><p>{field.after || '本版未列出'}</p></div>
          </div>
        </article>
      ))}
    </div>
  )
}

export function RevisionSheet({ task, onOpenTask }) {
  const candidates = (task.groupVersions || []).filter((v) => v.id !== task.id && v.status === 'completed')
  const validParentId = task.parent_id && candidates.some((v) => v.id === task.parent_id) ? task.parent_id : ''
  const defaultCompareId = validParentId || candidates[candidates.length - 1]?.id || ''
  const [compareId, setCompareId] = useState(defaultCompareId)
  const [parent, setParent] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setCompareId(validParentId || candidates[candidates.length - 1]?.id || '')
  }, [task.id, validParentId, candidates.length])

  useEffect(() => {
    if (!compareId) {
      setParent(null)
      return undefined
    }
    let live = true
    setError('')
    setParent(null)
    apiGet('/tasks/' + encodeURIComponent(compareId))
      .then((value) => { if (live) setParent(value) })
      .catch(() => { if (live) setError('目标对比版本暂时无法读取。你仍可以查看本次提交的要求。') })
    return () => { live = false }
  }, [compareId, attempt])

  const answers = task.clarification?.answers || []
  const notes = task.clarification?.notes
  const diff = parent && compareTasks(parent, task)

  return (
    <section className="hb-paper hb-delta">
      <header>
        <h2><IconFileDiff size={20} stroke={1.75} className="hb-icon" />版本对比</h2>
        {parent && (
          <button type="button" className="hb-task-link" onClick={() => onOpenTask(parent.id)}>
            <IconArrowLeft size={14} stroke={1.75} className="hb-icon" />打开第 {parent.revision || 1} 版
          </button>
        )}
      </header>

      {candidates.length > 0 && (
        <div className="hb-v2-compare-picker">
          <span>基准版本：</span>
          <select
            aria-label="选择要对比的历史版本"
            value={compareId}
            onChange={(e) => setCompareId(e.target.value)}
          >
            {candidates.map((v) => (
              <option key={v.id} value={v.id}>
                第 {v.revision || 1} 版{v.id === task.parent_id ? '（上一版）' : ''} · {v.id}
              </option>
            ))}
          </select>
          <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
          <strong>当前：第 {task.revision || 1} 版</strong>
        </div>
      )}

      <section className="hb-submitted">
        <h3>本版提交的修改要求</h3>
        {notes && <p>{notes}</p>}
        {!answers.length && !notes && <p>本版没有保存补充内容。</p>}
        {answers.map((q) => (
          <div key={q.id}>
            <small>{q.text}</small>
            <p className="hb-submitted-answer"><IconCheck size={14} stroke={1.75} className="hb-icon" /><span>{q.answer}</span></p>
          </div>
        ))}
      </section>

      {!compareId ? (
        <p className="hb-context-note">当前蓝图暂无其他已完成版本可供对照。</p>
      ) : error ? (
        <div className="hb-banner is-warn">
          {error}{' '}
          <button type="button" className="hb-task-link" onClick={() => setAttempt((n) => n + 1)}>重新读取</button>
        </div>
      ) : !parent ? (
        <p role="status">正在读取对比版本…</p>
      ) : !parent.result || !Object.keys(parent.result).length ? (
        <p>该对比版本缺少结构化结果，无法逐项比较。</p>
      ) : (
        <>
          <h2>方案中发生的变化{diff.changed.length > 0 && ' · ' + diff.changed.length + ' 项'}</h2>
          <p className="hb-context-note">按两版的需求、组件、工具权限和评审等字段逐项对照。字段变化不代表要求已经实现。</p>
          {diff.changed.length ? (
            <Changes entries={diff.changed} previous={parent.revision || 1} current={task.revision || 1} />
          ) : (
            <p className="hb-context-note">
              {task.mock ? '离线示例会保留你的回答和修改要求，不会用真实模型重写方案。' : ''}
              本次对照的方案字段没有变化，可在完整报告里核对其他内容。
            </p>
          )}
          {!!(diff.added.length + diff.removed.length) && (
            <section>
              <h3>待确认问题的变化</h3>
              {diff.added.map((q) => <p key={q.id}>新增 · {q.text}</p>)}
              {diff.removed.map((q) => <p key={q.id}>本版未列出 · {q.text}</p>)}
            </section>
          )}
          {!!diff.unchanged.length && (
            <details>
              <summary>保持不变的 {diff.unchanged.length} 项</summary>
              {diff.unchanged.map((field) => (
                <div key={field.key}><small>{field.key}</small><p>{field.after}</p></div>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  )
}
