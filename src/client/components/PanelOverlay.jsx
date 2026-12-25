import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { IconX } from '@tabler/icons-react'

/**
 * Pure-React (zero react-dom) panel-contained overlay manager for nested DSH Desktop & Web panels.
 *
 * All drawers, dialogs, and tooltips mount strictly inside `.hb-root` (`position: absolute`),
 * so nothing ever escapes onto DSH's sidebar, macOS traffic lights, or locks out the host window.
 * Also maintains a LIFO Escape stack so Esc only closes the topmost overlay.
 */
const PanelOverlayContext = createContext({
  rootRef: { current: null },
  registerEsc: () => () => {},
  setOverlay: () => {},
  removeOverlay: () => {},
  setTooltip: () => {},
})

export function PanelOverlayProvider({ rootRef, children }) {
  const escStackRef = useRef([])
  const [overlays, setOverlays] = useState([]) // [{ id, node }]
  const [tooltip, setTooltip] = useState(null)

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return
      const stack = escStackRef.current
      if (!stack.length) return
      // Scope Escape handling to focus inside this plugin panel (or document.body), never hijacking DSH host sidebar/header!
      const rootEl = rootRef?.current
      const active = document.activeElement
      if (rootEl && active && active !== document.body && active !== document.documentElement && !rootEl.contains(active)) {
        return
      }
      const top = stack[stack.length - 1]
      if (top?.handler) {
        e.preventDefault()
        e.stopPropagation()
        top.handler()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [rootRef])

  // Dismiss lingering tooltip whenever any modal/drawer opens above it
  useEffect(() => {
    if (overlays.length > 0) setTooltip(null)
  }, [overlays.length])

  const api = useRef(null)
  if (!api.current) {
    api.current = {
      rootRef,
      registerEsc(id, handler) {
        escStackRef.current = [...escStackRef.current.filter((x) => x.id !== id), { id, handler }]
        return () => {
          escStackRef.current = escStackRef.current.filter((x) => x.id !== id)
        }
      },
      setOverlay(id, node) {
        setOverlays((prev) => {
          const idx = prev.findIndex((x) => x.id === id)
          if (idx === -1) return [...prev, { id, node }]
          const next = [...prev]
          next[idx] = { id, node }
          return next
        })
      },
      removeOverlay(id) {
        setOverlays((prev) => prev.filter((x) => x.id !== id))
      },
      setTooltip(node) {
        setTooltip(node)
      },
    }
  }
  api.current.rootRef = rootRef

  return (
    <PanelOverlayContext.Provider value={api.current}>
      {children}
      {tooltip && (
        <div className="hb-tooltip-host" aria-hidden={false}>
          {tooltip}
        </div>
      )}
      {overlays.length > 0 && (
        <div className="hb-overlay-host">
          {overlays.map((o) => (
            <React.Fragment key={o.id}>{o.node}</React.Fragment>
          ))}
        </div>
      )}
    </PanelOverlayContext.Provider>
  )
}

export function usePanelOverlay() {
  return useContext(PanelOverlayContext)
}

export function useTopEscape(active, onClose) {
  const { registerEsc } = usePanelOverlay()
  const id = useId()
  const cbRef = useRef(onClose)
  cbRef.current = onClose
  useEffect(() => {
    if (!active) return undefined
    return registerEsc(id, () => cbRef.current?.())
  }, [active, id, registerEsc])
}

/**
 * Mounts arbitrary overlay JSX inside `.hb-root`'s top overlay layer without needing react-dom.
 */
export function PanelOverlaySlot({ children }) {
  const { setOverlay, removeOverlay } = usePanelOverlay()
  const id = useId()
  useLayoutEffect(() => {
    setOverlay(id, children)
  }, [id, children, setOverlay])
  useEffect(() => () => removeOverlay(id), [id, removeOverlay])
  return null
}

/**
 * Panel-contained modal dialog (replaces native `dialog.showModal()` so DSH host UI stays interactive).
 */
export function PanelDialog({ title, subtitle, eyebrow, children, onClose, className = '', wide = false }) {
  const panelRef = useRef(null)
  const openerRef = useRef(null)
  const titleId = useId()

  useTopEscape(true, onClose)

  useEffect(() => {
    openerRef.current = document.activeElement
    requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }))
    return () => {
      const prev = openerRef.current
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        try { prev.focus({ preventScroll: true }) } catch { /* ignore */ }
      }
    }
  }, [])

  const trapTab = (e) => {
    if (e.key !== 'Tab' || !panelRef.current) return
    const focusables = panelRef.current.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!focusables.length) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <PanelOverlaySlot>
      <div
        className="hb-panel-modal-backdrop"
        role="presentation"
        onClick={(e) => { if (e.target === e.currentTarget) onClose?.() }}
      >
        <div
          ref={panelRef}
          className={`hb-panel-modal ${wide ? 'is-wide' : ''} ${className}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          onKeyDown={trapTab}
        >
          <header className="hb-panel-modal-head">
            <div className="hb-panel-modal-title-wrap">
              {eyebrow && <div className="hb-eyebrow">{eyebrow}</div>}
              <h2 id={titleId}>{title}</h2>
              {subtitle && <p className="hb-meta-muted">{subtitle}</p>}
            </div>
            <button type="button" className="hb-btn hb-btn-icon" aria-label="关闭" onClick={onClose}>
              <IconX size={16} stroke={1.75} className="hb-icon" />
            </button>
          </header>
          <div className="hb-panel-modal-body">
            {children}
          </div>
        </div>
      </div>
    </PanelOverlaySlot>
  )
}
