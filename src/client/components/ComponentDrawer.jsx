import React, { useEffect, useRef, useState } from 'react'
import { apiGet } from '../api.js'
import { CopyIcon, XIcon } from './Icons.jsx'
import { Markdown } from './Markdown.jsx'
import { PanelOverlaySlot, useTopEscape } from './PanelOverlay.jsx'

export function ComponentDrawer({ componentId, onClose, onNotify }) {
  const [tab, setTab] = useState('doc')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const drawerRef = useRef(null)
  const openerRef = useRef(null)

  useTopEscape(Boolean(componentId), onClose)

  useEffect(() => {
    if (!componentId) return undefined
    let active = true
    openerRef.current = document.activeElement
    setTab('doc')
    setError('')
    setLoading(true)
    setData(null)
    apiGet(`/components/${encodeURIComponent(componentId)}`)
      .then((res) => { if (active) setData(res) })
      .catch((err) => { if (active) setError(err.message) })
      .finally(() => { if (active) setLoading(false) })
    requestAnimationFrame(() => drawerRef.current?.focus({ preventScroll: true }))
    return () => {
      active = false
      const prev = openerRef.current
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        try { prev.focus({ preventScroll: true }) } catch { /* ignore */ }
      }
    }
  }, [componentId])

  if (!componentId) return null

  const comp = data?.component
  const copyCode = async () => {
    if (!data?.code) return
    try {
      await navigator.clipboard.writeText(data.code)
      onNotify?.('参考代码已复制。')
    } catch {
      onNotify?.('复制失败，请手动选中复制。', true)
    }
  }

  const trapTab = (e) => {
    if (e.key !== 'Tab' || !drawerRef.current) return
    const focusables = drawerRef.current.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    if (!focusables.length) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === drawerRef.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <PanelOverlaySlot>
      <div className="hb-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div
          ref={drawerRef}
          className="hb-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="能力说明与参考代码"
          tabIndex={-1}
          onKeyDown={trapTab}
        >
          <div className="hb-drawer-head">
            <div>
              <h2>{comp ? `${comp.id} · ${comp.name}` : componentId}</h2>
              {comp && (
                <div className="hb-meta-muted" style={{ marginTop: 2 }}>
                  {comp.domain} · <code>{comp.folder}/</code>
                </div>
              )}
            </div>
            <div className="hb-actions-row">
              {data?.code && (
                <div className="hb-seg" role="tablist">
                  <button type="button" className={`hb-seg-btn ${tab === 'doc' ? 'is-active' : ''}`} onClick={() => setTab('doc')}>说明</button>
                  <button type="button" className={`hb-seg-btn ${tab === 'code' ? 'is-active' : ''}`} onClick={() => setTab('code')}>code.py</button>
                </div>
              )}
              <button type="button" className="hb-btn hb-btn-icon" aria-label="关闭" onClick={onClose}>
                <XIcon />
              </button>
            </div>
          </div>
          <div className="hb-drawer-body">
            {comp?.dshPackages?.length > 0 && (
              <div className="hb-banner" style={{ marginBottom: 18 }}>
                <strong>DSH 0.3 原生对应包：</strong>
                {comp.dshPackages.map((p, i) => (
                  <React.Fragment key={p}>
                    {i > 0 && ' · '}
                    <code style={{ fontFamily: 'var(--hb-mono)', fontSize: 12 }}>{p}</code>
                  </React.Fragment>
                ))}
              </div>
            )}
            {loading && <div className="hb-empty">正在读取能力说明…</div>}
            {error && <div className="hb-banner is-err">{error}</div>}
            {data && tab === 'doc' && <Markdown source={data.content} />}
            {data && tab === 'code' && (
              <div>
                <div className="hb-field-row" style={{ marginBottom: 10 }}>
                  <span className="hb-meta-muted">{comp?.code}</span>
                  <button type="button" className="hb-btn hb-btn-sm" onClick={copyCode}><CopyIcon />复制代码</button>
                </div>
                <div className="hb-prose"><pre><code>{data.code}</code></pre></div>
              </div>
            )}
          </div>
        </div>
      </div>
    </PanelOverlaySlot>
  )
}
