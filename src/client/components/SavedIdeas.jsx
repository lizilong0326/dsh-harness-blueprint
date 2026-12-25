import React, { useState } from 'react'
import { IconArrowRight, IconBookmark, IconX } from '@tabler/icons-react'

export function SavedIdeas({ ideas, onUse, onRemove, onRun, disabled, pending, mock }) {
  const [expanded, setExpanded] = useState(false)
  const [removing, setRemoving] = useState(null)
  if (!ideas?.length) return null
  return (
    <section className="hb-saved" aria-label="存下的想法">
      <header>
        <h2>存下的想法 <small>{ideas.length}</small></h2>
        {ideas.length > 3 && <button type="button" className="hb-btn hb-btn-sm hb-btn-ghost" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '查看全部'}</button>}
      </header>
      {(expanded ? ideas : ideas.slice(0, 3)).map(item => {
        const label = item.title || item.input.trim().split('\n', 1)[0].slice(0, 60)
        return (
          <div className="hb-idea-row" key={item.input}>
            <button className="hb-open-idea" type="button" onClick={() => onUse(item)} title={'编辑想法 · ' + item.input.slice(0, 200)}>
              <IconBookmark size={16} stroke={1.75} className="hb-icon" /><strong>{label}</strong>
            </button>
            {removing === item ? <>
              <button type="button" className="hb-btn hb-btn-sm" onClick={() => setRemoving(null)}>取消</button>
              <button type="button" className="hb-btn hb-btn-danger hb-btn-sm" onClick={() => { onRemove(item); setRemoving(null) }}>确认移除</button>
            </> : <>
              <button type="button" className="hb-run-card" disabled={disabled} aria-label={(mock ? '演示' : '一键生成') + label}
                onClick={() => onRun(item)}>
                {pending === item ? '启动中…' : mock ? '离线演示' : '一键生成'}<IconArrowRight size={14} stroke={1.75} className="hb-icon" />
              </button>
              <button className="hb-btn hb-btn-icon hb-btn-ghost" type="button" aria-label={'移除想法' + label} title="移除想法"
                onClick={() => setRemoving(item)}><IconX size={16} stroke={1.75} className="hb-icon" /></button>
            </>}
          </div>
        )
      })}
    </section>
  )
}
