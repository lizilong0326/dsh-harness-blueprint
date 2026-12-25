import React, { useRef } from 'react'
import { animate, stagger } from 'animejs'
import { useMotionEffect } from '../motion.js'
import { ArrowRightIcon } from './Icons.jsx'

const CAPABILITIES = {
  s03: '敏感操作前检查权限',
  s04: '记录关键操作',
  s05: '分步展示进度',
  s06: '拆分复杂任务',
  s07: '按需查找资料',
  s08: '长对话保留关键信息',
  s09: '跨对话记住偏好',
  s10: '中断后接着做',
  s11: '把耗时任务放到后台',
  s12: '按计划自动运行',
  s13: '同时处理多个独立任务',
  s14: '接入外部工具',
  s16: '按固定流程执行',
  s17: '自动检查结果是否达标',
}

const PERM_CN = {
  allow: '自动可做',
  ask: '先问人确认',
  deny: '明确禁止',
}

function humanToolAction(t) {
  const candidates = [t?.label, t?.description, t?.side_effect, t?.output]
  for (const raw of candidates) {
    const s = String(raw || '').trim()
    if (!s || /^(无|无副作用|只读|只读操作|none|-)$/i.test(s)) continue
    if (/^[a-z0-9_.\-/]+$/i.test(s)) continue
    const stripped = s.replace(/^(?:仅只读|只读)[：:，,\s]+/, '').trim()
    const firstClause = stripped.split(/[；;。]/)[0].trim()
    const clean = firstClause || stripped
    if (clean) return clean.length > 20 ? `${clean.slice(0, 19)}…` : clean
  }
  return t?.permission === 'ask' ? '需人工确认的外部动作' : t?.permission === 'deny' ? '受限高风险操作' : '信息检索或整理动作'
}

function summarizeTools(list, fallbackLabel) {
  if (!list.length) return ''
  const labels = []
  for (const t of list) {
    const label = humanToolAction(t)
    if (label && !labels.includes(label)) labels.push(label)
  }
  const preview = labels.slice(0, 2).join('、')
  if (!preview) return `${fallbackLabel} ${list.length} 项`
  return list.length > 2 ? `${list.length} 项（如：${preview}等）` : `${list.length} 项（${preview}）`
}

function ProductFacts({ result, title, mock, clarification }) {
  const headline = result.one_liner?.trim()
  const seen = new Set([headline, title])
  const rows = []

  const getFact = (key) => {
    const fact = result.facts?.[key]
    const value = (typeof fact === 'string' ? fact : fact?.value)?.trim()
    if (!value || seen.has(value) || (mock && /^(?:用户补充确认（第 |"[^"]+"\s*:)/.test(value))) return null
    seen.add(value)
    return { value, pending: fact?.status === '待确认' }
  }

  if (clarification?.notes) rows.push({ label: '本版要求', value: clarification.notes })

  const users = getFact('users')
  if (users) rows.push({ label: '谁来用', ...users })

  const coreLoop = getFact('core_loop') || getFact('goal')
  if (coreLoop) rows.push({ label: '核心任务', ...coreLoop })

  const deliverable = getFact('deliverable')
  if (deliverable) rows.push({ label: '产出结果', ...deliverable })

  // Automatic vs Ask-Human boundary (plain Chinese action summaries first; raw tool IDs tucked inside collapsible details)
  const toolList = Array.isArray(result.design?.tool_list) ? result.design.tool_list : []
  const allowTools = toolList.filter((t) => t.permission === 'allow')
  const askTools = toolList.filter((t) => t.permission === 'ask')
  const denyTools = toolList.filter((t) => t.permission === 'deny')
  const boundaryFact = getFact('boundaries')
  if (allowTools.length || askTools.length || denyTools.length) {
    rows.push({
      label: '操作边界',
      boundarySplit: { allow: allowTools, ask: askTools, deny: denyTools, all: toolList },
      value: boundaryFact?.value || '',
      pending: boundaryFact?.pending,
    })
  } else if (boundaryFact) {
    rows.push({ label: '操作边界', ...boundaryFact })
  }

  // Connected data & tools
  const toolsAndData = [
    ...(Array.isArray(result.elements?.tools) ? result.elements.tools : []),
    ...(Array.isArray(result.elements?.knowledge) ? result.elements.knowledge : []),
  ].map((s) => String(s || '').trim()).filter(Boolean)
  if (toolsAndData.length > 0) {
    rows.push({ label: '数据与工具', value: [...new Set(toolsAndData)].slice(0, 6).join(' · ') })
  }

  for (const [decision, label] of [['必选', '首版范围'], ['二期', '二期预留']]) {
    const actions = (result.components || []).filter((c) => c.decision === decision)
      .map((c) => CAPABILITIES[c.id]).filter(Boolean)
    if (actions.length) rows.push({ label, value: actions.join('、') })
  }

  return (
    <>
      {headline && title !== headline && <p className="hb-e1-oneliner">{headline}</p>}
      {rows.length ? (
        <div className="hb-e1-spec-table" role="region" aria-label="方案规格表">
          <dl className="hb-summary-facts">
            {rows.map(({ label, value, pending, boundarySplit }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {boundarySplit && (
                    <>
                      <div className="hb-e1-boundary-pills">
                        {boundarySplit.allow.length > 0 && (
                          <span className="hb-e1-btag is-allow">自动可做：{summarizeTools(boundarySplit.allow, '自动操作')}</span>
                        )}
                        {boundarySplit.ask.length > 0 && (
                          <span className="hb-e1-btag is-ask">先问人确认：{summarizeTools(boundarySplit.ask, '确认操作')}</span>
                        )}
                        {boundarySplit.deny.length > 0 && (
                          <span className="hb-e1-btag is-deny">明确禁止：{summarizeTools(boundarySplit.deny, '禁止操作')}</span>
                        )}
                      </div>
                      <details className="hb-e1-boundary-more">
                        <summary>展开 {boundarySplit.all.length} 项工具权限明细（研发参考）</summary>
                        <ul>
                          {boundarySplit.all.map((t, idx) => (
                            <li key={`${t.name || 'tool'}-${idx}`}>
                              <span className={`hb-e1-btag is-${t.permission || 'allow'}`}>{PERM_CN[t.permission] || t.permission}</span>
                              <span>{humanToolAction(t)}</span>
                              {t.name && <code>{t.name}</code>}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </>
                  )}
                  {value && <span>{value}</span>}
                  {pending && <span className="hb-badge is-warn">待确认</span>}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <p className="hb-context-note">还缺少具体信息。可以补充谁会用这个产品，以及希望拿到什么结果。</p>
      )}
    </>
  )
}

function AuditPriorities({ result, onShowGaps }) {
  const gapsValid = Array.isArray(result?.gaps)
  const urgent = gapsValid
    ? result.gaps.filter((g) => g.priority === 'P0' || g.priority === 'P1')
        .sort((a, b) => a.priority.localeCompare(b.priority))
    : []
  const first = urgent[0]
  return (
    <div className="hb-e1-audit-summary">
      <h2>
        {!gapsValid
          ? '体检结构化结果缺失或损坏，暂无法汇总差距'
          : first
            ? `有 ${urgent.length} 项功能需要优先核实`
            : '本次扫描没有发现需要优先核实的差距'}
      </h2>
      <p className="hb-scan-basis">
        {result?.prd_extract ? '对照你提供的需求检查' : '根据项目文件推测需求'}
        {Number.isFinite(result?.inventory?.file_count) && ` · 已查看 ${result.inventory.file_count} 个文件`}
      </p>
      {!gapsValid && (
        <p className="hb-context-note">未在本次产出中读取到有效的差距清单（audit.json），请查看「03 完整资料」中的报告与执行日志，或重新体检。</p>
      )}
      {first && (
        <div className="hb-first-gap">
          <strong>先核实「{CAPABILITIES[first.id] || first.name}」</strong>
          <p>{first.priority === 'P0' ? '代码里还没找到对应实现。' : '代码里只找到了部分线索，建议实际运行一次。'}</p>
          {first.evidence?.[0] && <div className="hb-gap-ev">{first.evidence[0]}</div>}
        </div>
      )}
      <button type="button" className="hb-task-link" onClick={onShowGaps}>
        查看全部差距与证据 <ArrowRightIcon />
      </button>
    </div>
  )
}

function SuitabilityCard({ suitability }) {
  if (!suitability) return null
  return (
    <div className={`hb-v2-suitability is-${suitability.level || 'agent'}`}>
      <div className="hb-v2-suitability-head">
        <span className="hb-v2-suitability-badge">{suitability.badge || '适配结论'}</span>
        <strong>{suitability.label}</strong>
        {suitability.recommendedMode && <span className="hb-v2-suitability-mode">建议形态：{suitability.recommendedMode}</span>}
      </div>
      <p>{suitability.summary}</p>
    </div>
  )
}

export function TaskOverview({ task, title = task.title, onShowGaps, onOpenComponent }) {
  const result = task.result || {}
  const suitability = task.suitability || result.suitability
  const designCheck = result.design_check
  const root = useRef(null)
  useMotionEffect(root, (_, node) => {
    const items = node.querySelectorAll('.hb-v2-suitability, .hb-e1-spec-table, .hb-e1-audit-summary, .hb-cap-strip')
    if (items.length) animate(items, { y: [6, 0], opacity: [0, 1], duration: 240, ease: 'out(3)', delay: stagger(40) })
  }, [task.id])
  const review = result.review
  const issue = review?.issues?.find((item) => item.severity === 'high') || review?.issues?.[0]
  const requiredCaps = (result.components || []).filter((c) => c.decision === '必选')
  const phase2Caps = (result.components || []).filter((c) => c.decision === '二期')
  return (
    <section ref={root} className="hb-task-summary" aria-label={task.kind === 'plan' ? '产品概览' : '检查结论'}>
      {task.kind === 'plan' && <SuitabilityCard suitability={suitability} />}
      {task.kind === 'audit'
        ? <AuditPriorities result={result} onShowGaps={onShowGaps} />
        : <ProductFacts result={result} title={title} mock={task.mock} clarification={task.clarification} />}
      {task.kind === 'plan' && (requiredCaps.length > 0 || phase2Caps.length > 0) && (
        <div className="hb-cap-strip" aria-label="选中的核心能力">
          <div className="hb-cap-strip-head">
            <strong>本版选用的核心能力</strong>
            <span>点任意能力查看通俗说明与 DSH 实现</span>
          </div>
          <div className="hb-cap-chips">
            {requiredCaps.map((c) => (
              <button
                key={c.id}
                type="button"
                className="hb-cap-chip is-req"
                title={c.reason || CAPABILITIES[c.id] || c.name}
                onClick={() => onOpenComponent?.(c.id)}
              >
                <span className="hb-cap-id">{c.id}</span>
                <span>{c.name}</span>
              </button>
            ))}
            {phase2Caps.map((c) => (
              <button
                key={c.id}
                type="button"
                className="hb-cap-chip is-p2"
                title={`二期预留 · ${c.reason || CAPABILITIES[c.id] || c.name}`}
                onClick={() => onOpenComponent?.(c.id)}
              >
                <span className="hb-cap-id">{c.id}</span>
                <span>{c.name}</span>
                <em>二期</em>
              </button>
            ))}
          </div>
        </div>
      )}
      {!task.mock && designCheck?.errors?.length > 0 && (
        <div className="hb-banner is-warn">
          <strong>机械自检提醒（{designCheck.errors.length} 项）　</strong>{designCheck.errors[0]}
        </div>
      )}
      {!task.mock && review?.ok === false && (
        <div className="hb-banner is-warn">
          <strong>建议先核实　</strong>{issue?.problem || review.summary || '请查看「完整资料」中的原始方案与评审意见。'}
        </div>
      )}
    </section>
  )
}
