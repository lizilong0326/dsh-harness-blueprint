import React, { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { IconSend } from '@tabler/icons-react'

function resize(field) {
  // Measure again from two rows so deleting text also shrinks the field.
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight}px`
}

export const ChatComposer = forwardRef(function ChatComposer({
  value, onChange, onSend, placeholder, hint, sending = false, disabled = false,
}, ref) {
  const fieldRef = useRef(null)
  const hintId = useId()
  const [fillCount, setFillCount] = useState(0)
  const locked = disabled || sending
  const canSend = !locked && Boolean(value.trim())

  useImperativeHandle(ref, () => ({
    focus: () => fieldRef.current?.focus(),
    focusAfterFill: () => setFillCount((count) => count + 1),
  }), [])

  useLayoutEffect(() => { resize(fieldRef.current) }, [value])

  useLayoutEffect(() => {
    if (typeof ResizeObserver !== 'function') return
    const field = fieldRef.current
    let width = field.clientWidth
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return
      width = field.clientWidth
      resize(field)
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [])

  // Wait for the controlled value to land before placing the caret, even on a repeat click.
  useLayoutEffect(() => {
    if (!fillCount) return
    const field = fieldRef.current
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
    field.scrollTop = field.scrollHeight
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      field.parentElement.animate?.(
        [{ backgroundColor: 'var(--hb-accent-soft)' }, { backgroundColor: 'var(--hb-surface)' }],
        { duration: 520, easing: 'ease-out' },
      )
    }
  }, [fillCount])

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault()
      e.stopPropagation()
      if (canSend && !e.repeat) onSend(value)
    }
  }

  return (
    <div className="hb-v2-composer-dock">
      <div className="hb-v2-chat-composer" aria-busy={sending}>
        <textarea
          ref={fieldRef}
          rows={2}
          value={value}
          disabled={locked}
          aria-label={placeholder}
          aria-describedby={hintId}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="hb-v2-composer-bar">
          <div className="hb-v2-composer-help" id={hintId}>
            <span>Enter 发送<span className="hb-v2-newline-hint"> · Shift+Enter 换行</span></span>
            {hint && <span className="hb-v2-composer-hint">{hint}</span>}
          </div>
          <button
            type="button"
            className="hb-btn hb-btn-primary hb-v2-send"
            disabled={!canSend}
            onClick={() => onSend(value)}
          >
            <IconSend size={16} stroke={1.75} className="hb-icon" />{sending ? '发送中…' : '发送'}
          </button>
        </div>
      </div>
    </div>
  )
})
