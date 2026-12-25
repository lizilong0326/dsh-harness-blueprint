import React, { useEffect, useRef, useState } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowRight,
  IconBookmark,
  IconFolder,
  IconFolderSearch,
  IconMessageCircle,
  IconPaperclip,
  IconPencil,
  IconSparkles,
  IconX,
} from '@tabler/icons-react'
import { apiPost, listDshWorkspaces, pickDirectory } from '../api.js'
import { IntakeChat } from '../components/IntakeChat.jsx'
import { PanelDialog } from '../components/PanelOverlay.jsx'
import { draftStorageKey, importDocument, readDrafts, saveDraftBranch, validateStart } from '../drafts.js'
import { examples } from '../examples.js'
import { ideasStorageKey, readIdeas, taskRequest, updateIdeas } from '../ideas.js'

export function CreateView({
  ctx,
  bootstrap,
  tasks,
  storageScopeKey = 'local',
  createIntent = null,
  onConsumeIntent,
  onCreated,
  onOpenTask,
  onNavigate,
  onNotify,
  prefill,
  onConsumePrefill,
}) {
  const localPathsAllowed = bootstrap?.localPathsAllowed !== false
  const [drafts, setDrafts] = useState(() => {
    const saved = readDrafts(undefined, storageScopeKey)
    return { ...saved, kind: localPathsAllowed ? saved.kind : 'plan' }
  })
  const { kind, project } = drafts
  const { title, input } = drafts[kind]
  const isAudit = kind === 'audit'
  const [previous, setPrevious] = useState(null)
  const [entryMode, setEntryMode] = useState('direct') // direct | intake (when kind === 'plan')
  const [speedMode, setSpeedMode] = useState('standard') // fast | standard (default) | deep
  const [mock, setMock] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [maxCalls, setMaxCalls] = useState(16)
  const [maxTokens, setMaxTokens] = useState(400000)
  const [ideas, setIdeas] = useState(() => readIdeas(undefined, storageScopeKey))
  const scopeRef = useRef(storageScopeKey)
  const [pending, setPending] = useState(null)
  const submitting = useRef(false)
  const homeRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(true)
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  const pathRef = useRef(null)
  const workspaces = listDshWorkspaces(ctx)
  const missingModel = bootstrap && !bootstrap.activeRoute && !mock
  const active = tasks.find((t) => ['running', 'stopping'].includes(t.status))
  const disabled = !!pending || !!active || !bootstrap || !!missingModel

  const activeTab = isAudit ? 'audit' : entryMode

  // Apply explicit navigation intent from HomeView or sidebar CTA
  useEffect(() => {
    if (!createIntent) return
    const targetMode = createIntent.mode === 'audit' && localPathsAllowed
      ? 'audit'
      : createIntent.mode === 'intake'
        ? 'intake'
        : 'direct'
    if (targetMode === 'audit') {
      setDrafts((d) => {
        saveDraftBranch('kind', 'audit', undefined, storageScopeKey)
        return { ...d, kind: 'audit' }
      })
    } else {
      setDrafts((d) => {
        saveDraftBranch('kind', 'plan', undefined, storageScopeKey)
        return { ...d, kind: 'plan' }
      })
      setEntryMode(targetMode)
    }
    if (createIntent.mock) setMock(true)
    setError('')
    onConsumeIntent?.()
  }, [createIntent, localPathsAllowed, storageScopeKey, onConsumeIntent])

  // Keep scroll container cleanly reset at 0 for locked studio layout
  useEffect(() => {
    homeRef.current?.closest('.hb-scroll')?.scrollTo(0, 0)
  }, [activeTab])

  // Reload scoped drafts & saved ideas whenever hosted account scope resolves/switches
  useEffect(() => {
    if (scopeRef.current === storageScopeKey) return
    scopeRef.current = storageScopeKey
    setPrevious(null)
    const nextDrafts = readDrafts(undefined, storageScopeKey)
    setDrafts({ ...nextDrafts, kind: localPathsAllowed ? nextDrafts.kind : 'plan' })
    setIdeas(readIdeas(undefined, storageScopeKey))
  }, [storageScopeKey, localPathsAllowed])

  useEffect(() => {
    const iKey = ideasStorageKey(storageScopeKey)
    const dKey = draftStorageKey(storageScopeKey)
    const refresh = (e) => {
      if (!e.key || e.key === iKey) setIdeas(readIdeas(undefined, storageScopeKey))
      if (e.key === dKey) {
        const latest = readDrafts(undefined, storageScopeKey)
        setDrafts((cur) => ({
          ...cur,
          plan: cur.kind === 'plan' ? cur.plan : latest.plan,
          audit: cur.kind === 'audit' ? cur.audit : latest.audit,
          project: cur.kind === 'audit' ? cur.project : latest.project,
        }))
      }
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storageScopeKey])

  useEffect(() => {
    if (!prefill) return
    setPrevious({ kind: 'plan', draft: drafts.plan })
    const nextPlan = { input: prefill.input, title: (prefill.title || '').slice(0, 100) }
    setDrafts((d) => ({ ...d, kind: 'plan', plan: nextPlan }))
    setSaved(saveDraftBranch('plan', nextPlan, undefined, storageScopeKey))
    setEntryMode('direct')
    onConsumePrefill?.()
  }, [prefill, storageScopeKey])

  function edit(fields) {
    setError('')
    if (previous?.kind === kind) setPrevious(null)
    setDrafts((d) => {
      const nextBranch = { ...d[kind], ...fields }
      setSaved(saveDraftBranch(kind, nextBranch, undefined, storageScopeKey))
      return { ...d, [kind]: nextBranch }
    })
  }

  function updateProjectPath(nextProject) {
    setError('')
    setDrafts((d) => {
      setSaved(saveDraftBranch('project', nextProject, undefined, storageScopeKey))
      return { ...d, project: nextProject }
    })
  }

  function switchTab(nextTab) {
    setError('')
    if (nextTab === 'audit') {
      if (!localPathsAllowed) return
      setDrafts((d) => {
        setSaved(saveDraftBranch('kind', 'audit', undefined, storageScopeKey))
        return { ...d, kind: 'audit' }
      })
      return
    }
    setDrafts((d) => {
      if (d.kind === 'plan') return d
      setSaved(saveDraftBranch('kind', 'plan', undefined, storageScopeKey))
      return { ...d, kind: 'plan' }
    })
    setEntryMode(nextTab)
  }

  function changeIdea(idea, remove) {
    try {
      setIdeas(updateIdeas(idea, remove, undefined, storageScopeKey))
      if (!remove) {
        edit({ title: '', input: '' })
        inputRef.current?.focus()
      }
      onNotify(remove ? '已移除这条草稿' : '想法已存为草稿，随时可以在首页或「草稿与示例」中找回')
    } catch (err) {
      onNotify(err.message, true)
    }
  }

  function insert(document) {
    setDrafts((d) => {
      const targetKind = d.kind === 'audit' ? 'audit' : 'plan'
      const nextBranch = { title: (document.title || '').slice(0, 100), input: document.input || '' }
      setSaved(saveDraftBranch(targetKind, nextBranch, undefined, storageScopeKey))
      setPrevious({ kind: targetKind, draft: d[targetKind] })
      return { ...d, [targetKind]: nextBranch }
    })
    setError('')
    if (!isAudit) setEntryMode('direct')
    setTemplatesOpen(false)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  async function chooseFile(file) {
    if (!file) return
    try {
      const doc = await importDocument(file)
      insert({ ...doc, title: title || doc.title })
      onNotify('已导入 ' + file.name)
    } catch (err) {
      setError(err.message)
    }
  }

  async function chooseProject() {
    setPicking(true)
    setError('')
    try {
      const res = await pickDirectory(ctx)
      if (res.path) updateProjectPath(res.path)
      else if (!res.supported) {
        setError('当前环境不支持弹窗选目录，请直接粘贴完整路径或点下方工作区。')
        pathRef.current?.focus()
      }
    } catch (err) {
      setError(err.message || '无法打开文件夹选择器。')
    } finally {
      setPicking(false)
    }
  }

  async function generate(idea = null) {
    if (submitting.current || disabled) return
    const body = {
      ...taskRequest({ kind, title, input, project, mock, maxCalls, maxTokens }, idea),
      speed_mode: isAudit ? 'standard' : speedMode,
      strict_vote: !isAudit && speedMode === 'deep',
    }
    const issue = validateStart({ ...body, maxCalls, maxTokens })
    if (issue) {
      setError(issue)
      if (isAudit && !project.trim()) pathRef.current?.focus()
      else if ((!isAudit && !body.input.trim()) || body.input.length > 150000) inputRef.current?.focus()
      else setOptionsOpen(true)
      return
    }
    submitting.current = true
    setPending(idea || 'editor')
    setError('')
    try {
      const task = await apiPost('/tasks', body)
      onCreated(task)
    } catch (err) {
      setError(err.message || '未能启动，请稍后重试。')
    } finally {
      submitting.current = false
      setPending(null)
    }
  }

  const hasCustomOptions = mock || (!isAudit && speedMode !== 'standard') || Number(maxCalls) !== 16 || Number(maxTokens) !== 400000
  const speedLabels = { fast: '快速初稿', standard: '标准', deep: '深度精审' }

  return (
    <div ref={homeRef} className={`hb-start is-studio-locked${activeTab === 'intake' ? ' is-intake-mode' : ''}`}>
      {/* Unified compact studio mode switcher */}
      <div className="hb-entry-bar">
        <div className="hb-v2-entry-switch" role="tablist" aria-label="创建方式">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'direct'}
            aria-pressed={activeTab === 'direct'}
            onClick={() => switchTab('direct')}
          >
            <IconPencil size={14} stroke={1.75} className="hb-icon" /><span>直接写想法 / 传文档</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'intake'}
            aria-pressed={activeTab === 'intake'}
            onClick={() => switchTab('intake')}
          >
            <IconMessageCircle size={14} stroke={1.75} className="hb-icon" /><span>AI 对话帮我梳理</span>
          </button>
          {localPathsAllowed && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'audit'}
              aria-pressed={activeTab === 'audit'}
              onClick={() => switchTab('audit')}
            >
              <IconFolderSearch size={14} stroke={1.75} className="hb-icon" /><span>体检已有项目</span>
            </button>
          )}
        </div>
        <div className="hb-entry-bar-right">
          {mock && <span className="hb-badge is-warn">离线演示模式</span>}
          <button type="button" className="hb-btn hb-btn-ghost hb-btn-sm hb-create-home-btn" aria-label="返回工作台首页" onClick={() => onNavigate?.('home')}>
            <IconArrowLeft size={14} stroke={1.75} className="hb-icon" />
            <span className="hb-create-home-full">工作台首页</span>
            <span className="hb-create-home-short" aria-hidden="true">首页</span>
          </button>
        </div>
      </div>

      {active && (
        <div className="hb-banner hb-busy">
          <span>「{active.title}」{active.status === 'stopping' ? '正在停止' : '正在生成中'}，完成后可新建下一份任务。</span>
          <button type="button" className="hb-btn hb-btn-primary hb-btn-sm" onClick={() => onOpenTask(active.id, null, 'blueprint')}>
            查看当前进度 <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
          </button>
        </div>
      )}

      {missingModel && (
        <div className="hb-banner is-warn hb-busy">
          <span>请先在左下角侧边栏切换模型（或在 DSH「设置 → 模型」中配置），也可以先开启离线演示体验全流程。</span>
          <button type="button" className="hb-btn hb-btn-sm" onClick={() => { setMock(true); setError('') }}>
            开启离线演示
          </button>
        </div>
      )}

      {error && activeTab === 'intake' && (
        <div className="hb-banner is-err" role="alert">{error}</div>
      )}

      {activeTab === 'intake' ? (
        <IntakeChat
          mock={mock}
          disabled={disabled}
          onUseDraft={(d) => {
            insert(d)
            setEntryMode('direct')
          }}
          onGenerateDraft={(d) => {
            generate({ title: d.title, input: d.input })
          }}
        />
      ) : (
        <form
          noValidate
          className={`hb-editor hb-editor-locked${dragging ? ' is-dragging' : ''}`}
          onSubmit={(e) => { e.preventDefault(); generate() }}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={(e) => { if (!e.relatedTarget?.nodeType || !e.currentTarget.contains(e.relatedTarget)) setDragging(false) }}
          onDrop={(e) => { e.preventDefault(); setDragging(false); chooseFile(e.dataTransfer.files?.[0]) }}
        >
          {/* Compact Title / Context Header */}
          <div className="hb-editor-head">
            <input
              type="text"
              className="hb-editor-title-input"
              aria-label="蓝图名称（选填）"
              value={title}
              maxLength={100}
              onChange={(e) => edit({ title: e.target.value })}
              placeholder={isAudit ? '体检报告名称（选填，默认取文件夹名）' : '蓝图名称（选填，默认自动提取第一行）'}
            />
            {!isAudit && (
              <div className="hb-speed-seg" role="group" aria-label="生成速度与深度档位">
                {[
                  ['fast', '快速', '快速初稿：合并拆解与建模、跳过独立审稿重写（2 次调用，最快出初稿）'],
                  ['standard', '标准', '标准（默认）：完整 5 步 + 独立审稿，轻量步骤自动分流快模型'],
                  ['deep', '深度', '深度精审：全程主模型 + 独立审稿重写 + 3 票严谨复核'],
                ].map(([val, label, tip]) => (
                  <button
                    key={val}
                    type="button"
                    className={`hb-speed-btn${speedMode === val ? ' is-active' : ''}`}
                    aria-pressed={speedMode === val}
                    title={tip}
                    onClick={() => setSpeedMode(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <span className="hb-editor-counter">
              {input.trim() ? `${input.length.toLocaleString()} 字` : '支持拖入 .md / .txt'}
            </span>
          </div>

          {isAudit && (
            <div className="hb-project hb-project-compact">
              <label className="hb-label" htmlFor="hb-project-path">要检查的项目目录（只读扫描，绝不修改代码）</label>
              <div className="hb-path-row">
                <input
                  ref={pathRef}
                  className="hb-input"
                  id="hb-project-path"
                  value={project}
                  placeholder="粘贴本地绝对路径，或点击右侧选择文件夹"
                  onChange={(e) => updateProjectPath(e.target.value)}
                />
                <button type="button" className="hb-btn" disabled={picking} onClick={chooseProject}>
                  <IconFolder size={16} stroke={1.75} className="hb-icon" />{picking ? '选择中…' : '选择文件夹'}
                </button>
              </div>
              {workspaces.length > 0 && (
                <div className="hb-chips">
                  <span className="hb-chip-label">DSH 工作区</span>
                  {workspaces.slice(0, 6).map((w) => (
                    <button
                      key={w.workspaceId || w.path}
                      type="button"
                      className="hb-chip"
                      title={w.path}
                      aria-pressed={w.path === project}
                      onClick={() => updateProjectPath(w.path)}
                    >
                      <IconFolder size={14} stroke={1.75} className="hb-icon" /><span>{w.name || w.path.split('/').pop()}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Scrollable main writing canvas filling remaining viewport height */}
          <div className="hb-editor-body">
            {isAudit && (
              <label className="hb-label" htmlFor="hb-idea-input">对照需求说明（选填，留空则根据代码反推）</label>
            )}
            <textarea
              ref={inputRef}
              id="hb-idea-input"
              aria-label={isAudit ? '对照需求' : '描述你的产品想法'}
              value={input}
              key={kind}
              maxLength={150000}
              onChange={(e) => edit({ input: e.target.value })}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.currentTarget.form.requestSubmit()
                }
              }}
              placeholder={
                isAudit
                  ? '可粘贴你期望这个项目具备的功能或 PRD；留空也会自动按代码推测项目目标。也可以把 .md / .txt 拖进来。'
                  : '写下你的产品想法、使用人、核心流程和操作边界…\n\n例如：帮销售团队整理每周客户拜访记录，提取商机风险和下周跟进清单；对外发邮件前必须先让我确认。\n\n也可以直接把 .md / .txt 需求文档拖进来，或点左下角「草稿与示例」快速填入。'
              }
            />
          </div>

          {previous?.kind === kind && (
            <div className="hb-insert-note" role="status">
              <span>已填入「{title || '内容'}」 · {input.length.toLocaleString()} 字</span>
              <button className="hb-link" type="button" onClick={() => { edit(previous.draft); inputRef.current?.focus() }}>
                <IconArrowBackUp size={14} stroke={1.75} className="hb-icon" />撤销填入
              </button>
            </div>
          )}

          {error && <p className="hb-start-error hb-editor-msg" role="alert">{error}</p>}
          {!saved && <p className="hb-start-error hb-editor-msg" role="status">本地草稿未能保存，离开前请复制内容。</p>}

          {/* Permanently pinned bottom action bar */}
          <div className="hb-editor-tools">
            <div className="hb-text-actions">
              <button type="button" onClick={() => fileRef.current?.click()} title="选择或拖入 Markdown、纯文本文件（最多 600 KB）">
                <IconPaperclip size={16} stroke={1.75} className="hb-icon" /><span>导入文档</span>
              </button>
              {!isAudit && (
                <button type="button" onClick={() => setTemplatesOpen(true)} title="从暂存草稿或精选示例快速填入">
                  <IconSparkles size={16} stroke={1.75} className="hb-icon" />
                  <span>草稿与示例</span>
                  {ideas?.length > 0 && <em className="hb-tool-tag">{ideas.length}</em>}
                </button>
              )}
              <button
                type="button"
                title="生成档位与预算设置"
                aria-label="高级设置"
                aria-expanded={optionsOpen}
                className={hasCustomOptions ? 'is-customized' : undefined}
                onClick={() => setOptionsOpen(true)}
              >
                <IconAdjustmentsHorizontal size={16} stroke={1.75} className="hb-icon" />
                <span>高级设置</span>
                {hasCustomOptions && <em className="hb-tool-tag is-accent">{!isAudit && speedMode !== 'standard' ? speedLabels[speedMode] : '已调'}</em>}
              </button>
            </div>
            <input
              type="file"
              ref={fileRef}
              hidden
              accept=".md,.txt,.markdown"
              onChange={(e) => { chooseFile(e.target.files?.[0]); e.target.value = '' }}
            />
            <div className="hb-create-actions">
              {!isAudit && !!input.trim() && (
                <button
                  type="button"
                  className="hb-btn hb-btn-ghost"
                  disabled={!!pending}
                  onClick={() => changeIdea({ title, input }, false)}
                  title="只存到本机，不调用模型"
                >
                  <IconBookmark size={16} stroke={1.75} className="hb-icon" />暂存草稿
                </button>
              )}
              <button
                type="submit"
                className="hb-btn hb-btn-primary"
                disabled={disabled}
                aria-busy={pending === 'editor'}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                title="⌘ / Ctrl + Enter"
              >
                {pending === 'editor'
                  ? '正在启动…'
                  : mock
                    ? (isAudit ? '开始离线体检' : '开始离线演示')
                    : (isAudit ? '开始项目体检' : '生成产品蓝图')}
                <span className="hb-run-icon" aria-hidden="true"><IconArrowRight size={16} stroke={1.75} className="hb-icon" /></span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Advanced Run Options Dialog (never expands or breaks single-screen layout) */}
      {optionsOpen && (
        <PanelDialog
          title="高级生成设置"
          subtitle="调整生成档位、离线演示模式与本次预算上限"
          onClose={() => setOptionsOpen(false)}
          className="hb-manage-dialog"
        >
          <div className="hb-options hb-options-modal" id="hb-run-options">
            {!isAudit && (
              <div className="hb-manage-scope" role="radiogroup" aria-label="生成档位">
                {[
                  ['fast', '快速初稿', '合并拆解与建模、跳过独立审稿重写（仅 2 次调用，适合快速拉出首版方案）'],
                  ['standard', '标准（默认推荐）', '完整 5 步流水线 + 独立审稿；若主模型为深度思考模型，轻量步骤自动分流快模型'],
                  ['deep', '深度精审', '全阶段使用主模型 + 独立审稿重写 + 自动开启 3 票严谨复核（适合正式立项评审）'],
                ].map(([val, titleText, descText]) => (
                  <label key={val} className={`hb-manage-radio${speedMode === val ? ' is-selected' : ''}`}>
                    <input
                      type="radio"
                      name="hb-speed-mode"
                      checked={speedMode === val}
                      onChange={() => setSpeedMode(val)}
                    />
                    <div>
                      <strong>{titleText}</strong>
                      <small>{descText}</small>
                    </div>
                  </label>
                ))}
              </div>
            )}
            <label className="hb-switch-row">
              <input type="checkbox" checked={mock} onChange={(e) => { setMock(e.target.checked); setError('') }} />
              <span><strong>离线演示</strong> · 不调用模型，使用模拟数据快速走一遍流程</span>
            </label>
            <div className="hb-budget-row">
              <label className="hb-budget-field">
                调用上限
                <input type="number" min={1} max={100} value={maxCalls} onChange={(e) => { setMaxCalls(e.target.value); setError('') }} />
              </label>
              <label className="hb-budget-field">
                Token 上限
                <input type="number" min={1000} max={2000000} step={1000} value={maxTokens} onChange={(e) => { setMaxTokens(e.target.value); setError('') }} />
              </label>
            </div>
            <div className="hb-manage-actions">
              <button type="button" className="hb-btn hb-btn-primary" onClick={() => setOptionsOpen(false)}>完成</button>
            </div>
          </div>
        </PanelDialog>
      )}

      {/* Quick Picker Dialog for Saved Drafts & Example Templates */}
      {templatesOpen && (
        <PanelDialog
          title="草稿与精选示例"
          subtitle="点击即可填入当前编辑器，支持直接修改后再生成"
          onClose={() => setTemplatesOpen(false)}
          wide
        >
          <div className="hb-tpl-picker">
            {ideas?.length > 0 && (
              <section className="hb-tpl-section">
                <h3>已暂存草稿（{ideas.length}）</h3>
                <div className="hb-tpl-list">
                  {ideas.map((item) => {
                    const label = item.title || item.input.trim().split('\n', 1)[0].slice(0, 60)
                    return (
                      <div key={item.input} className="hb-tpl-item">
                        <button type="button" className="hb-tpl-pick" onClick={() => insert(item)}>
                          <strong>{label}</strong>
                          <span>{item.input.slice(0, 96)}{item.input.length > 96 ? '…' : ''}</span>
                        </button>
                        <button
                          type="button"
                          className="hb-btn hb-btn-icon hb-btn-ghost"
                          aria-label={`移除草稿 ${label}`}
                          title="移除草稿"
                          onClick={() => changeIdea(item, true)}
                        >
                          <IconX size={16} stroke={1.75} className="hb-icon" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
            <section className="hb-tpl-section">
              <h3>精选示例模板</h3>
              <div className="hb-tpl-list">
                {examples.map((item) => (
                  <div key={item.title} className="hb-tpl-item">
                    <button type="button" className="hb-tpl-pick" onClick={() => insert(item)}>
                      <strong>{item.title}</strong>
                      <span>{item.caption}</span>
                    </button>
                    <button
                      type="button"
                      className="hb-btn hb-btn-sm"
                      disabled={disabled}
                      onClick={() => { setTemplatesOpen(false); generate(item) }}
                    >
                      {mock ? '离线演示' : '直接生成'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </PanelDialog>
      )}
    </div>
  )
}
