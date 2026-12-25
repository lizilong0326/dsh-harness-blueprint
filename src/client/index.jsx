import React from 'react'
import { App } from './App.jsx'
import { CompassIcon } from './components/Icons.jsx'

/* global __HB_STYLES__ */

const PANEL_ID = 'harness-blueprint'
const STYLE_ATTR = 'dsh-harness-blueprint'

class PanelBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="hb-root" style={{ alignItems: 'center', justifyContent: 'center', padding: 32 }}>
          <div className="hb-card" style={{ maxWidth: 440, padding: 24, textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>蓝图工作台遇到异常</h2>
            <p className="hb-meta-muted" style={{ margin: '0 0 16px' }}>{String(this.state.error?.message || this.state.error)}</p>
            <button type="button" className="hb-btn hb-btn-primary" onClick={() => this.setState({ error: null })}>重试</button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export const name = 'dsh-harness-blueprint'
export const inject = ['slots']

export function apply(ctx) {
  ctx.effect(() => {
    if (typeof document === 'undefined' || !document.head) return undefined
    const style = document.createElement('style')
    style.setAttribute('data-hb-style', STYLE_ATTR)
    style.textContent = __HB_STYLES__
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'dsh-harness-blueprint: styles')

  function MainPanelWithPortal(props) {
    const Portal = typeof props?.useDocumentPortal === 'function' ? props.useDocumentPortal() : null
    return (
      <PanelBoundary>
        <App ctx={ctx} Portal={Portal} />
      </PanelBoundary>
    )
  }

  function SidebarIcon(props) {
    return <CompassIcon size={typeof props?.size === 'number' ? props.size : 17} />
  }

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 25,
        label: () => '蓝图工作台',
      },
      SidebarIcon,
    ),
  )

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      { name: 'main', key: PANEL_ID },
      MainPanelWithPortal,
    ),
  )
}

export default { name, inject, apply }
