import React, { useRef, useState } from 'react'
import { IconArrowRight } from '@tabler/icons-react'
import { animate, spring, stagger } from 'animejs'
import { examples } from '../examples.js'
import { useMotionEffect } from '../motion.js'
import { PanelDialog } from './PanelOverlay.jsx'

function ExamplePreview({ example, onUse, onClose }) {
  return (
    <PanelDialog title={example.title} eyebrow={`示例蓝图 · ${example.type}`} onClose={onClose} className="hb-sample-dialog">
      <article tabIndex={0} aria-label="示例内容" className="hb-sample-article">
        <h3>谁会用它</h3><p>{example.user}</p>
        <h3>一次完整的使用过程</h3>
        <ol>{example.process.map((s) => <li key={s}>{s}</li>)}</ol>
        <h3>用户会得到什么</h3><p>{example.output}</p>
        <h3>需要守住的边界</h3><p>{example.boundary}</p>
        <h3>怎么验证效果</h3><ul>{example.checks.map((s) => <li key={s}>{s}</li>)}</ul>
        <div className="hb-sample-question"><h3>待确认</h3><p>{example.question}</p></div>
      </article>
      <footer className="hb-sample-footer">
        <span>只填入示例文字，不调用模型。</span>
        <button className="hb-btn hb-btn-primary" type="button" onClick={() => { onClose(); onUse(example) }}>
          填入并改一改 <IconArrowRight size={16} stroke={1.75} className="hb-icon" />
        </button>
      </footer>
    </PanelDialog>
  )
}

export function Examples({ onUse, onRun, disabled, pending, mock }) {
  const [preview, setPreview] = useState(null)
  const gridRef = useRef(null)
  useMotionEffect(gridRef, (scope, grid) => {
    animate(grid.querySelectorAll('.hb-idea-card'), {
      opacity: [0, 1], y: [14, 0], duration: 300, delay: stagger(65, { start: 50 }), ease: 'out(3)',
    })
    const presses = new Map()
    function respond(event) {
      const card = event.target.closest('button:not(:disabled)')?.closest('.hb-idea-card')
      if (!card) return
      if (presses.has(card)) presses.get(card).restart()
      else presses.set(card, scope.execute(() => animate(card, {
        scale: [0.975, 1], ease: spring({ bounce: 0.22, duration: 320 }),
      })))
    }
    grid.addEventListener('click', respond)
    return () => grid.removeEventListener('click', respond)
  }, [])

  return (
    <section className="hb-examples" aria-label="示例模板">
      <header>
        <h2>不知道怎么开头？点个现成例子试试</h2>
        <span>{mock ? '当前离线演示，不调用模型' : '点击图片可预览需求结构，或直接填入改一改'}</span>
      </header>
      <div className="hb-idea-grid" ref={gridRef}>
        {examples.map((item) => (
          <article className="hb-idea-card" key={item.title}>
            <button
              type="button"
              className="hb-preview-card"
              aria-haspopup="dialog"
              aria-label={'预览' + item.title}
              onClick={() => setPreview(item)}
            >
              <img src={item.image} alt="" draggable={false} />
              <strong>{item.title}</strong>
              <span>{item.caption}</span>
            </button>
            <footer>
              <button className="hb-customize" type="button" aria-label={'填入并修改' + item.title} onClick={() => onUse(item)}>
                填入改一改
              </button>
              <button
                type="button"
                className="hb-run-card"
                disabled={disabled}
                aria-label={(mock ? '演示' : '直接生成') + item.title}
                aria-busy={pending === item}
                onClick={() => onRun(item)}
              >
                {pending === item ? '启动中…' : mock ? '离线演示' : '直接生成'}
                <span className="hb-run-icon" aria-hidden="true"><IconArrowRight size={14} stroke={1.75} className="hb-icon" /></span>
              </button>
            </footer>
          </article>
        ))}
      </div>
      {preview && <ExamplePreview example={preview} onClose={() => setPreview(null)} onUse={onUse} />}
    </section>
  )
}
