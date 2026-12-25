import React, { useEffect, useState } from 'react'
import { apiText, artifactUrl } from '../api.js'
import { classifyQuestions, questionsForStage, readReply } from '../decisions.js'
import { formatDuration, processData } from '../process.js'
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, CopyIcon, DownloadIcon } from './Icons.jsx'
import { IconFileText, IconBraces } from '@tabler/icons-react'
import { Markdown } from './Markdown.jsx'

const STATUS = {
  planned: '待开始', running: '进行中', done: '已完成', error: '未成功',
  interrupted: '已中断', skipped: '已跳过', conditional: '按需执行',
}
const active = task => ['running', 'stopping'].includes(task.status)
const tokenText = tokens => {
  const parts = []
  if (Number.isFinite(tokens?.input_tokens)) parts.push('输入 ' + tokens.input_tokens.toLocaleString())
  if (Number.isFinite(tokens?.output_tokens)) parts.push('输出 ' + tokens.output_tokens.toLocaleString())
  const cache = (tokens?.cache_read_tokens || 0) + (tokens?.cache_write_tokens || 0)
  if (cache > 0) parts.push('缓存 ' + cache.toLocaleString())
  return parts.join(' · ')
}

function Elapsed({ node }) {
  const since = node.status === 'running' ? node.startedAt : null
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!since) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  const time = formatDuration(since ? now - since : node.durationMs)
  return time && !node.cached ? <span className="hb-proc-time">{time}</span> : null
}

function Fields({ rows }) {
  return (
    <dl className="hb-proc-fields">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  )
}

function ComponentChoices({ allComponents = [], decisions, onOpenComponent }) {
  const selected = new Map(decisions.map(item => [item.id, item]))
  const components = new Map(allComponents.map(item => [item.id, item]))
  for (const item of decisions) if (!components.has(item.id)) components.set(item.id, item)
  if (!components.size) return null
  return (
    <details className="hb-proc-more">
      <summary>查看组件和选择依据
        <span>{decisions.length ? '首版必选 ' + decisions.filter(c => c.decision === '必选').length + ' 项' : '暂无选择记录'}</span>
        <ChevronDownIcon />
      </summary>
      <div className="hb-proc-components">
        {[...components.values()].map(comp => {
          const decision = selected.get(comp.id)
          const paths = [comp.folder, ...(comp.dshPackages || [])].filter(Boolean).join(' · ')
          return <div key={comp.id}>
            <button type="button" className="hb-proc-link" onClick={() => onOpenComponent?.(comp.id)}
              disabled={!onOpenComponent || !/^s\d{2}$/.test(comp.id)}>
              {comp.id} {comp.name}<ArrowRightIcon size={14} />
            </button>
            <span data-required={decision?.decision === '必选'}>{decision?.decision || '未记录'}</span>
            <div>
              {comp.one_liner && <p>{comp.one_liner}</p>}
              {decision?.reason && <p>{decision.reason}</p>}
              {paths && <small>{paths}</small>}
            </div>
          </div>
        })}
      </div>
    </details>
  )
}

function RelatedQuestions({ task, stage, storageScopeKey = 'local', onOpenTab }) {
  const rawItems = questionsForStage(task, stage)
  const { userQuestions } = classifyQuestions(task)
  const userIds = new Set(userQuestions.map((q) => q.id))
  const items = rawItems.filter((item) => userIds.has(item.id))
  if (!items.length) return null
  const { answers } = readReply(task, undefined, storageScopeKey)
  const waiting = items.filter(item=>!answers[item.id]?.trim())
  const first = waiting[0] || items[0]
  return <div className="hb-proc-questions">
    <div>
      <small>{stage ? '相关问题' : '这版方案需要你确认的内容'} · 已答 {items.length-waiting.length} / {items.length}</small>
      <strong>{first.text}</strong>
    </div>
    <button type="button" className="hb-proc-link" onClick={()=>onOpenTab('questions',first.id)}>
      {waiting.length ? '回答这题' : '查看回答'} <ArrowRightIcon />
    </button>
  </div>
}

function StageRow({ node, number, task, stage, files, storageScopeKey, onOpenTab }) {
  const running = node.status === 'running'
  const cached = node.cached && node.status === 'done'
  const status = running && task.status === 'stopping' ? '停止中'
    : cached ? '沿用上次结果' : node.status === 'planned' && !active(task) ? '未执行' : STATUS[node.status] || '未记录'
  const path = [node.sourcePath, node.artifactPath].filter(Boolean).join(' → ')
  const usage = tokenText(node.tokens)
  const relevantFiles = files.filter(f => node.id === 'scanner' ? f.file === 'inventory.json'
    : node.id === 'render' && f.file !== 'inventory.json')
  const preview = stage?.preview || relevantFiles.map(f => f.file).join(' · ')
  return (
    <details className="hb-proc-step" data-step={node.status} aria-current={running ? 'step' : undefined}>
      <summary>
        <span className="hb-proc-dot" aria-hidden="true">{node.status === 'done' ? <CheckIcon /> : number}</span>
        <span className="hb-proc-description">
          <strong>{node.name}</strong>
          <small>{preview || node.hint || node.detail}</small>
        </span>
        <span className="hb-proc-step-meta">
          <span className="hb-proc-status">{status}</span>
          <Elapsed key={node.startedAt} node={node} />
        </span>
        <ChevronDownIcon />
      </summary>
      <div className="hb-proc-detail">
        {stage && <Fields rows={stage.rows} />}
        {stage && <RelatedQuestions task={task} stage={stage.id} storageScopeKey={storageScopeKey} onOpenTab={onOpenTab} />}
        {relevantFiles.length > 0 && <button type="button" className="hb-proc-link" onClick={() => onOpenTab('outputs')}>
          查看已生成的文件 <ArrowRightIcon />
        </button>}
        {node.status === 'done' && !stage && !relevantFiles.length && <p>这一步没有保留可预览的内容。</p>}
        {node.detail && <p>{node.detail}</p>}
        {node.summary && <p>{node.summary}</p>}
        <div className="hb-proc-meta">
          {[node.label, node.folder, cached && formatDuration(node.durationMs) && '上次用时 ' + formatDuration(node.durationMs),
            usage && (cached ? '上次用量 · ' : '') + usage + ' tokens'].filter(Boolean).join(' · ')}
          {path && <code>{path}</code>}
        </div>
      </div>
    </details>
  )
}

function Diagnostics({ task, extra }) {
  const budget = task.budget || task.result?.budget
  const usage = tokenText(budget)
  return <>
    {extra.length > 0 && <details className="hb-proc-more">
      <summary>其他步骤<span>跳过或按需执行</span><ChevronDownIcon /></summary>
      <div className="hb-proc-notes">
        {extra.map(s => <p key={s.id}><b>{s.name}</b>　{s.skipReason || s.hint}</p>)}
      </div>
    </details>}
    <details className="hb-proc-more">
      <summary>模型用量和运行日志<ChevronDownIcon /></summary>
      <div className="hb-proc-notes">
        {task.mock ? <p>离线演示，未调用模型。</p> : <>
          {task.model && <p>本次模型　{task.model}</p>}
          <p>{Number.isFinite(budget?.calls) ? '已调用 ' + budget.calls + ' 次' : '暂无调用次数记录'}{usage && ' · ' + usage + ' tokens'}</p>
          {(task.max_calls || budget?.max_calls) && <p>调用上限　{task.max_calls || budget.max_calls} 次</p>}
          {(task.max_tokens || budget?.max_tokens) && <p>用量上限　{(task.max_tokens || budget.max_tokens).toLocaleString()} tokens</p>}
        </>}
        <pre className="hb-proc-raw" tabIndex={0}>{task.logs || '暂无运行日志。'}</pre>
      </div>
    </details>
    {task.path && <details className="hb-proc-more">
      <summary>本机保存位置<ChevronDownIcon /></summary>
      <div className="hb-proc-notes"><code>{task.path}</code></div>
    </details>}
  </>
}

function headline(task, node) {
  if (task.status === 'completed') return '本次处理已完成'
  if (task.status === 'stopping') return '正在停止任务'
  if (task.status === 'running') return node ? '正在' + node.name : '正在处理'
  const state = task.status === 'failed' ? '未成功' : task.status === 'stopped' ? '已停止' : '已中断'
  return node ? node.name + ' · ' + state : '任务' + state
}

export function ProcessView({ task, allComponents, storageScopeKey = 'local', onOpenComponent, onOpenTab }) {
  const { steps, extra, current, files, stages, decisions, outputs } = processData(task)
  return (
    <div className="hb-v2-proc-wrap">
      <section className="hb-proc-paper" aria-label="详细进程">
        <header className="hb-proc-head">
          <div>
            <h2 role="status">{headline(task, current)}</h2>
            {steps.length > 0 && <p>展开任意步骤查看结构化产出与耗时</p>}
          </div>
          {outputs.length > 0 && <button type="button" className="hb-proc-link" onClick={() => onOpenTab('outputs')}>
            查看 {outputs.length} 项产出 <ArrowRightIcon />
          </button>}
        </header>
        {current?.detail && !task.error && <p className="hb-proc-context">{current.detail}</p>}
        {!steps.length && <p className="hb-proc-empty">{active(task) ? '等待第一条步骤记录。' : '这次任务未保存详细步骤。'}</p>}
        <div className="hb-proc-steps">
          {steps.map((node, index) => (
            <StageRow
              key={node.id}
              number={index + 1}
              node={node}
              task={task}
              stage={stages.find((item) => item.id === node.id)}
              files={files}
              storageScopeKey={storageScopeKey}
              onOpenTab={onOpenTab}
            />
          ))}
        </div>
        <ComponentChoices {...{ allComponents, decisions, onOpenComponent }} />
        <Diagnostics {...{ task, extra }} />
      </section>
    </div>
  )
}

// Read only when opened. A live task update must not send the same request
// again or replace a document the user is reading.
function FilePreview({ taskId, file, onNotify }) {
  const [content, setContent] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    apiText(artifactUrl(taskId, file))
      .then(text => { if (active) setContent(text) })
      .catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [taskId, file, attempt])

  if (error) return <p role="alert">{error} <button className="hb-proc-link" type="button"
    onClick={() => { setError(''); setAttempt(n => n + 1) }}>重试</button></p>
  if (content === null) return <p role="status">正在读取文件…</p>
  if (!content.trim()) return <p>文件内容为空。</p>
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      onNotify?.('已复制完整文件内容。')
    } catch { onNotify?.('复制失败，请手动选中文本复制。', true) }
  }
  const preview = content.slice(0, 60000)
  return <>
    <div className="hb-proc-file-top">
      <button className="hb-proc-link" type="button" onClick={copy}><CopyIcon />复制全文</button>
      {preview.length < content.length && <small>仅预览前 6 万字，下载可查看全文。</small>}
    </div>
    <div className="hb-proc-file-body" tabIndex={0} aria-label={file + ' 内容'}>
      {file.endsWith('.md') && !['input.md', 'prd.md'].includes(file)
        ? <Markdown source={preview} /> : <pre className="hb-proc-raw">{preview}</pre>}
    </div>
  </>
}

function FileRow({ item, task, onNotify, onOpenTab }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="hb-proc-file">
      <button type="button" className="hb-proc-file-title" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className="hb-proc-doc-icon" aria-hidden="true">{item.file.endsWith('.json')?<IconBraces size={20} stroke={1.75} className="hb-icon"/>:<IconFileText size={20} stroke={1.75} className="hb-icon"/>}</span>
        <span className="hb-proc-description"><strong>{item.title}</strong><small>{item.file}</small></span>
        <span>{open ? '收起' : '查看'}</span><ChevronDownIcon/>
      </button>
      <a className="hb-proc-link" href={artifactUrl(task.id, item.file, true)} download={item.file} aria-label={'下载' + item.file}>
        <DownloadIcon />下载
      </a>
      {open && <div className="hb-proc-preview">
        {item.rows && <Fields rows={item.rows} />}
        {item.tab && task.status === 'completed' && <button className="hb-proc-link" type="button" onClick={() => onOpenTab(item.tab)}>
          {item.tab === 'prd' ? '打开需求文档' : '打开完整报告'}<ArrowRightIcon />
        </button>}
        <FilePreview taskId={task.id} file={item.file} onNotify={onNotify} />
      </div>}
    </div>
  )
}

export function OutputView({ task, allComponents, storageScopeKey = 'local', onOpenComponent, onOpenTab, onNotify }) {
  const { outputs, files, previews, materials, decisions } = processData(task)
  const fileRow = item => <FileRow key={task.id + '/' + item.file} {...{ item, task, onNotify, onOpenTab }} />
  return (
    <section className="hb-proc-paper" aria-label="已产出">
      <header className="hb-proc-head">
        <div>
          <h2>{outputs.length ? '已产出 ' + outputs.length + ' 项' : '暂无产出'}</h2>
          {outputs.length > 0 && <p>{files.length} 份文件 · {previews.length} 份阶段摘要{active(task) && ' · 生成中，内容自动更新'}</p>}
        </div>
        <button className="hb-proc-link" type="button" onClick={() => onOpenTab('process')}>查看详细进程 <ArrowRightIcon /></button>
      </header>
      {!outputs.length && <p className="hb-proc-empty">
        {active(task) ? '第一步有结果后，会自动显示在这里。' : '没有找到可查看的阶段摘要或文件。'}
      </p>}
      <RelatedQuestions task={task} storageScopeKey={storageScopeKey} onOpenTab={onOpenTab} />
      {files.length > 0 && <div className="hb-proc-section">
        <h3>已保存的文件</h3>
        {files.map(fileRow)}
      </div>}
      {previews.length > 0 && <div className="hb-proc-section">
        <h3>阶段摘要</h3>
        {previews.map(item => <details className="hb-proc-result" key={item.id}>
          <summary>
            <span className="hb-proc-description">
              <strong>{item.title}{item.cached && ' · 已复用'}</strong>
              <small>{item.preview}</small>
            </span>
            <ChevronDownIcon />
          </summary>
          <div className="hb-proc-preview">
            <Fields rows={item.rows} />
            <RelatedQuestions task={task} stage={item.id} storageScopeKey={storageScopeKey} onOpenTab={onOpenTab} />
            {item.id === 'rules' && <ComponentChoices {...{ allComponents, decisions, onOpenComponent }} />}
          </div>
        </details>)}
      </div>}
      {materials.length > 0 && <details className="hb-proc-more">
        <summary>原始材料<span>{materials.length} 份，不计入产出</span><ChevronDownIcon /></summary>
        {materials.map(fileRow)}
      </details>}
    </section>
  )
}

export function OutputSummary({ task, onOpenTab }) {
  const { outputs, stages, files } = processData(task)
  if (!outputs.length) return null
  const latest = files.find(item => item.tab === 'report') || stages.at(-1) || files[0]
  return (
    <button type="button" className="hb-proc-summary" onClick={() => onOpenTab('outputs')}>
      <span className="hb-proc-description">
        <strong>已产出 {outputs.length} 项　{outputs.slice(-3).map(item => item.title).join(' · ')}</strong>
        <small>{latest.preview}</small>
      </span>
      <span className="hb-proc-link">查看全部 <ArrowRightIcon /></span>
    </button>
  )
}
