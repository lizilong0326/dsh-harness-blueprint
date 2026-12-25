import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconCpu,
  IconPlus,
  IconRoute,
  IconSparkles,
  IconStack2,
  IconX,
} from '@tabler/icons-react'
import { PanelOverlaySlot, usePanelOverlay, useTopEscape } from './PanelOverlay.jsx'

export const TOUR_STEPS = [
  {
    id: 'welcome',
    target: null,
    Icon: IconSparkles,
    badge: '欢迎使用',
    title: '欢迎来到产品蓝图工作台',
    desc: '把一句话想法、需求文档或已有本地代码，推导为可拍板、可试玩、可交研发的完整 Agent 产品方案。用 30 秒带你快速认识 4 个核心入口。',
    chips: ['01 写想法 / 理需求', '02 AI 推导产品蓝图', '03 拍板待定与沙盒试玩', '04 分角色导出交付包'],
  },
  {
    id: 'create',
    target: '[data-tour="new-btn"]',
    Icon: IconPlus,
    badge: '三种发起方式',
    title: '从这里开始新建蓝图或体检项目',
    desc: '支持「直接写想法 / 拖入文档」「AI 对话 2–6 轮帮你梳理」和「只读体检已有代码」。新建页顶部可一键切换「快速 / 标准 / 深度」三档速度（默认标准）。',
  },
  {
    id: 'nav',
    target: '[data-tour="nav-group"]',
    Icon: IconStack2,
    badge: '资产管理与百科',
    title: '管理历史版本与查阅 s01–s17 能力',
    desc: '「我的蓝图」按主题归组 V1/V2/V3，支持重命名、批量清理与任意两版对比；「能力百科」内置 17 项标准 Agent 工程能力文档与参考源码，随时查阅。',
  },
  {
    id: 'model',
    target: '[data-tour="model-switcher"]',
    Icon: IconCpu,
    badge: '复用 DSH 模型底座',
    title: '左下角随时切换工作台模型',
    desc: '直接复用 DeepSeek Harness 已配置的模型，无需单独填 API Key。日常推荐快模型（如 deepseek-flash）约 1 分钟出稿；若用重思考模型，标准档会自动分流快模型提速。',
  },
  {
    id: 'detail',
    target: null,
    Icon: IconRoute,
    badge: '四步闭环 + 实时路径',
    title: '审阅、试玩与一键研发交接',
    desc: '生成中右侧「执行路径」会实时点亮每一步；完成后可依次「看蓝图 → 拍板修订（支持 AI 帮我想想）→ 沙盒试玩（权限硬拦截）→ 一键导出评审稿 / PRD / 研发交接包」。',
    chips: ['01 看蓝图', '02 拍板与修订', '03 沙盒试玩', '04 完整资料与导出'],
  },
]

function measureTarget(rootEl, selector) {
  if (!rootEl) return { rootW: 960, rootH: 720, hole: null }
  const rootRect = rootEl.getBoundingClientRect()
  const rootW = Math.max(1, rootRect.width)
  const rootH = Math.max(1, rootRect.height)
  if (!selector) return { rootW, rootH, hole: null }
  const target = rootEl.querySelector(selector)
  if (!target) return { rootW, rootH, hole: null }
  const rect = target.getBoundingClientRect()
  if (rect.width < 12 || rect.height < 12) return { rootW, rootH, hole: null }
  const pad = 6
  const x = Math.max(4, rect.left - rootRect.left - pad)
  const y = Math.max(4, rect.top - rootRect.top - pad)
  const right = Math.min(rootW - 4, rect.right - rootRect.left + pad)
  const bottom = Math.min(rootH - 4, rect.bottom - rootRect.top + pad)
  const w = right - x
  const h = bottom - y
  if (w < 16 || h < 16) return { rootW, rootH, hole: null }
  return { rootW, rootH, hole: { x, y, w, h } }
}

function computeCardStyle(rootW, rootH, hole) {
  const cardW = Math.min(392, Math.max(280, rootW - 32))
  const estH = 264
  if (!hole || rootW < 620) {
    return {
      width: `${cardW}px`,
      left: '50%',
      top: '50%',
      transform: 'translate(-50%, -50%)',
    }
  }
  const gap = 18
  const spaceRight = rootW - (hole.x + hole.w)
  if (spaceRight >= cardW + gap + 12) {
    const left = hole.x + hole.w + gap
    const idealTop = hole.y + hole.h / 2 - estH / 2
    const top = Math.max(16, Math.min(rootH - estH - 16, idealTop))
    return {
      width: `${cardW}px`,
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
    }
  }
  const spaceBelow = rootH - (hole.y + hole.h)
  const left = Math.max(16, Math.min(rootW - cardW - 16, hole.x))
  if (spaceBelow >= estH + gap + 12) {
    return {
      width: `${cardW}px`,
      left: `${Math.round(left)}px`,
      top: `${Math.round(hole.y + hole.h + gap)}px`,
    }
  }
  const top = Math.max(16, hole.y - estH - gap)
  return {
    width: `${cardW}px`,
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
  }
}

export function OnboardingTour({ open, onClose }) {
  const [stepIdx, setStepIdx] = useState(0)
  const [layout, setLayout] = useState({ rootW: 960, rootH: 720, hole: null })
  const { rootRef } = usePanelOverlay()
  const cardRef = useRef(null)
  const maskId = useId().replace(/:/g, '')
  const titleId = useId()

  useTopEscape(open, onClose)

  useEffect(() => {
    if (open) setStepIdx(0)
  }, [open])

  const step = TOUR_STEPS[stepIdx] || TOUR_STEPS[0]
  const isFirst = stepIdx === 0
  const isLast = stepIdx === TOUR_STEPS.length - 1

  const updateMeasure = useCallback(() => {
    if (!open) return
    setLayout(measureTarget(rootRef?.current, step.target))
  }, [open, rootRef, step.target])

  useLayoutEffect(() => {
    if (!open) return undefined
    updateMeasure()
    const el = rootRef?.current
    if (!el || typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(updateMeasure)
    ro.observe(el)
    window.addEventListener('resize', updateMeasure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updateMeasure)
    }
  }, [open, rootRef, updateMeasure])

  useEffect(() => {
    if (!open) return undefined
    requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }))
    const onKey = (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        if (isLast) onClose?.()
        else setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1))
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (!isFirst) setStepIdx((i) => Math.max(0, i - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, isFirst, isLast, onClose])

  if (!open) return null

  const StepIcon = step.Icon
  const cardStyle = computeCardStyle(layout.rootW, layout.rootH, layout.hole)

  const trapTab = (e) => {
    if (e.key !== 'Tab' || !cardRef.current) return
    const focusables = cardRef.current.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
    if (!focusables.length) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === cardRef.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <PanelOverlaySlot>
      <div className="hb-tour-layer" role="presentation">
        {/* SVG Spotlight Scrim strictly inside .hb-root */}
        <svg className="hb-tour-mask" width="100%" height="100%" aria-hidden="true">
          <defs>
            <mask id={`hb-tour-mask-${maskId}`}>
              <rect x="0" y="0" width="100%" height="100%" fill="#FFFFFF" />
              {layout.hole && (
                <rect
                  x={layout.hole.x}
                  y={layout.hole.y}
                  width={layout.hole.w}
                  height={layout.hole.h}
                  rx="12"
                  ry="12"
                  fill="#000000"
                />
              )}
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            width="100%"
            height="100%"
            className="hb-tour-scrim-fill"
            mask={`url(#hb-tour-mask-${maskId})`}
          />
        </svg>

        {/* Crisp Apple Blue focus ring around highlighted target */}
        {layout.hole && (
          <div
            className="hb-tour-ring"
            aria-hidden="true"
            style={{
              left: `${layout.hole.x}px`,
              top: `${layout.hole.y}px`,
              width: `${layout.hole.w}px`,
              height: `${layout.hole.h}px`,
            }}
          />
        )}

        {/* Guided Popover Card */}
        <div
          ref={cardRef}
          className="hb-tour-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          style={cardStyle}
          onKeyDown={trapTab}
        >
          <div className="hb-tour-head">
            <div className="hb-tour-badge-row">
              <span className="hb-tour-icon">
                <StepIcon size={16} stroke={1.75} className="hb-icon" />
              </span>
              <span className="hb-tour-step-tag">
                {stepIdx + 1} / {TOUR_STEPS.length} · {step.badge}
              </span>
            </div>
            <button
              type="button"
              className="hb-btn hb-btn-icon hb-btn-ghost"
              aria-label="关闭引导"
              title="关闭引导（Esc）"
              onClick={onClose}
            >
              <IconX size={16} stroke={1.75} className="hb-icon" />
            </button>
          </div>

          <h2 id={titleId} className="hb-tour-title">{step.title}</h2>
          <p className="hb-tour-desc">{step.desc}</p>

          {step.chips && (
            <div className="hb-tour-chips">
              {step.chips.map((c) => (
                <span key={c} className="hb-tour-chip">{c}</span>
              ))}
            </div>
          )}

          <div className="hb-tour-foot">
            <div className="hb-tour-dots" aria-hidden="true">
              {TOUR_STEPS.map((s, idx) => (
                <span key={s.id} className={`hb-tour-dot${idx === stepIdx ? ' is-active' : ''}`} />
              ))}
            </div>

            <div className="hb-tour-actions">
              {!isLast && (
                <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm" onClick={onClose}>
                  跳过
                </button>
              )}
              {!isFirst && (
                <button
                  type="button"
                  className="hb-btn hb-btn-sm"
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                >
                  <IconArrowLeft size={14} stroke={1.75} className="hb-icon" />上一步
                </button>
              )}
              {isLast ? (
                <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={onClose}>
                  <IconCheck size={14} stroke={1.75} className="hb-icon" />开始使用
                </button>
              ) : (
                <button
                  type="button"
                  className="hb-btn hb-btn-primary hb-btn-sm"
                  onClick={() => setStepIdx((i) => Math.min(TOUR_STEPS.length - 1, i + 1))}
                >
                  下一步<IconArrowRight size={14} stroke={1.75} className="hb-icon" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </PanelOverlaySlot>
  )
}
