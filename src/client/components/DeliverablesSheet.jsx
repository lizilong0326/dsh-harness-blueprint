import React, { useEffect, useState } from 'react'
import {
  IconAlertTriangle,
  IconArrowRight,
  IconBriefcase,
  IconCode,
  IconDownload,
  IconFileDescription,
  IconPackage,
  IconShieldCheck,
} from '@tabler/icons-react'
import { apiGet, apiText, deliverableUrl, handoffZipUrl } from '../api.js'
import { SheetDialog } from './LiveSample.jsx'
import { Markdown } from './Markdown.jsx'

const ROLES = [
  {
    id: 'review',
    title: '产品评审稿',
    subtitle: '给产品评审会 / 业务决策人看：是否适合做 Agent、使用流程、大白话能力范围、待拍板问题',
    icon: IconFileDescription,
    filename: '产品评审稿.md',
  },
  {
    id: 'solution',
    title: '老板一页纸 / 方案汇报稿',
    subtitle: '给业务方 / 领导汇报看：解决什么问题、分期计划、安全边界与人工兜底、部署保障',
    icon: IconBriefcase,
    filename: '方案汇报稿.md',
  },
  {
    id: 'prd',
    title: '产品需求文档 (PRD.md)',
    subtitle: '统一归档原始需求、结构化事实与历次已确认回答',
    icon: IconCode,
    filename: 'PRD.md',
  },
]

export function DeliverablesSheet({ task, onClose, onStartDshHandoff, onNotify }) {
  const [preview, setPreview] = useState(null)
  const [loadingPreview, setLoadingPreview] = useState(true)
  const [previewError, setPreviewError] = useState('')
  const [activeDoc, setActiveDoc] = useState(null) // { id, title, text }
  const [loadingDoc, setLoadingDoc] = useState(false)
  const [riskConfirmed, setRiskConfirmed] = useState(false)
  const [checkAttempt, setCheckAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setLoadingPreview(true)
    setPreviewError('')
    setPreview(null)
    setRiskConfirmed(false)
    apiGet(`/tasks/${encodeURIComponent(task.id)}/handoff/preview`)
      .then((res) => { if (live) setPreview(res) })
      .catch((err) => { if (live) setPreviewError(err.message || '无法加载交付清单与安全检查结果。') })
      .finally(() => { if (live) setLoadingPreview(false) })
    return () => { live = false }
  }, [task.id, checkAttempt])

  async function openPreview(role) {
    setLoadingDoc(true)
    try {
      const text = await apiText(deliverableUrl(task.id, role.id, false))
      setActiveDoc({ ...role, text })
    } catch (err) {
      onNotify?.(err.message || '读取文档失败。', true)
    } finally {
      setLoadingDoc(false)
    }
  }

  const warnings = Array.isArray(preview?.safetyWarnings) ? preview.safetyWarnings : []
  const hasWarnings = warnings.length > 0
  const zipBlocked = loadingPreview || Boolean(previewError) || !preview || (hasWarnings && !riskConfirmed)
  const zipBlockedLabel = loadingPreview
    ? '安全检查中…'
    : previewError || !preview
      ? '检查失败，暂不可下载'
      : '请先确认提醒'

  return (
    <SheetDialog title={`导出与交接 · 第 ${task.revision || 1} 版`} onClose={onClose}>
      {activeDoc ? (
        <div className="hb-v2-doc-preview">
          <div className="hb-v2-doc-preview-bar">
            <button type="button" className="hb-btn hb-btn-sm" onClick={() => setActiveDoc(null)}>返回导出清单</button>
            <div className="hb-actions-row">
              <button
                type="button"
                className="hb-btn hb-btn-sm"
                onClick={async () => {
                  try { await navigator.clipboard.writeText(activeDoc.text); onNotify?.(`已复制${activeDoc.title}。`) }
                  catch { onNotify?.('复制失败。', true) }
                }}
              >
                复制全文
              </button>
              <a className="hb-btn hb-btn-primary hb-btn-sm" href={deliverableUrl(task.id, activeDoc.id, true)} download={activeDoc.filename}>
                <IconDownload size={14} stroke={1.75} className="hb-icon" />下载 {activeDoc.filename}
              </a>
            </div>
          </div>
          <div className="hb-v2-doc-scroll">
            <Markdown source={activeDoc.text} />
          </div>
        </div>
      ) : (
        <div className="hb-v2-deliv">
          <p className="hb-v2-deliv-lead">
            同一份结构化蓝图（第 {task.revision || 1} 版）按角色自动生成对应文档，保证评审、汇报与研发交接口径完全一致。
          </p>
          {preview?.pendingCounts?.user > 0 && (
            <div className="hb-deliv-pending-note">
              <span>本版还有 <strong>{preview.pendingCounts.user} 项</strong> 业务细节待拍板，可以直接导出评审，也可以先回「02 拍板与修订」补全后再导终版。</span>
            </div>
          )}

          <div className="hb-v2-role-grid">
            {ROLES.map((role) => {
              const Icon = role.icon
              return (
                <div key={role.id} className="hb-v2-role-card">
                  <div className="hb-v2-role-icon"><Icon size={20} stroke={1.75} className="hb-icon" /></div>
                  <div className="hb-v2-role-body">
                    <strong>{role.title}</strong>
                    <p>{role.subtitle}</p>
                  </div>
                  <div className="hb-v2-role-actions">
                    <button type="button" className="hb-btn hb-btn-sm" disabled={loadingDoc} onClick={() => openPreview(role)}>预览</button>
                    <a className="hb-btn hb-btn-sm" href={deliverableUrl(task.id, role.id, true)} download={role.filename}>
                      <IconDownload size={14} stroke={1.75} className="hb-icon" />下载
                    </a>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="hb-v2-zip-box">
            <div className="hb-v2-zip-head">
              <div>
                <h3><IconPackage size={16} stroke={1.75} className="hb-icon" /> 一键开发交付包（.zip）</h3>
                <p>包含 PRD、完整方案、产品评审稿、迭代记录、开发开工指令，以及自动补齐依赖的参考组件源码。</p>
              </div>
              {zipBlocked ? (
                <button type="button" className="hb-btn hb-btn-primary" disabled>
                  <IconDownload size={16} stroke={1.75} className="hb-icon" />{zipBlockedLabel}
                </button>
              ) : (
                <a
                  className="hb-btn hb-btn-primary"
                  href={handoffZipUrl(task.id, hasWarnings && riskConfirmed, preview?.safetyToken || '')}
                  download={preview?.filename || 'blueprint-handoff.zip'}
                >
                  <IconDownload size={16} stroke={1.75} className="hb-icon" />下载交付包
                </a>
              )}
            </div>

            {loadingPreview ? (
              <p className="hb-meta-muted" style={{ marginTop: 10 }}>正在检查交付包清单与导出前安全门禁…</p>
            ) : previewError ? (
              <div className="hb-banner is-err" role="alert" style={{ margin: '10px 0 6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span>导出前安全检查失败，暂不允许下载：{previewError}</span>
                <button type="button" className="hb-btn hb-btn-sm" onClick={() => setCheckAttempt((n) => n + 1)}>
                  重新检查
                </button>
              </div>
            ) : preview && (
              <>
                {hasWarnings ? (
                  <div className="hb-banner is-warn" style={{ margin: '10px 0 6px' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                      <IconAlertTriangle size={16} stroke={1.75} className="hb-icon" style={{ marginTop: 2 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <strong>导出前安全门禁提醒（共 {warnings.length} 处）</strong>
                        <ul className="hb-e1-warning-list">
                          {warnings.map((w, i) => (
                            <li key={i}>{w.file}：{w.reason}</li>
                          ))}
                        </ul>
                        <label className="hb-e1-safety-confirm">
                          <input
                            type="checkbox"
                            checked={riskConfirmed}
                            onChange={(e) => setRiskConfirmed(e.target.checked)}
                          />
                          <span>我已逐条核对以上全部 {warnings.length} 处敏感内容提醒，确认导出交付包</span>
                        </label>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="hb-v2-safe-ok">
                    <IconShieldCheck size={16} stroke={1.75} className="hb-icon" /> 已完成敏感字段预检，未发现密钥、私钥或本机绝对路径泄露。
                  </div>
                )}

                <div className="hb-v2-zip-meta">
                  <span>共 {preview.manifest?.length || 0} 个文件</span>
                  <span>· 参考组件 {preview.componentIds?.length || 0} 个（{preview.componentIds?.join(', ')}）</span>
                  <span>· 待确认：业务 {preview.pendingCounts?.user || 0} / 技术 {preview.pendingCounts?.dev || 0}</span>
                </div>

                <details className="hb-v2-manifest">
                  <summary>查看打包文件清单</summary>
                  <ul>
                    {(preview.manifest || []).map((f) => (
                      <li key={f.name}>
                        <code>{f.name}</code>
                        <span>{(f.bytes / 1024).toFixed(1)} KB</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </div>

          <div className="hb-v2-deliv-foot">
            <button type="button" className="hb-btn" onClick={() => { onClose?.(); onStartDshHandoff?.() }}>
              直接在 DSH 对话中继续开发 <IconArrowRight size={14} stroke={1.75} className="hb-icon" />
            </button>
            <button type="button" className="hb-btn hb-btn-ghost" onClick={onClose}>关闭</button>
          </div>
        </div>
      )}
    </SheetDialog>
  )
}
