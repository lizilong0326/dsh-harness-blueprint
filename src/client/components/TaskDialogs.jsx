import React, { useEffect, useRef, useState } from 'react'
import { IconAlertTriangle, IconTrash } from '@tabler/icons-react'
import { apiDelete, apiPatch, apiPost } from '../api.js'
import { playFeedbackKey, replyKey } from '../decisions.js'
import { saveSampleDraft } from '../studio.js'
import { PanelDialog } from './PanelOverlay.jsx'

export function taskShortTitle(task) {
  const title = task?.title || task?.id || '未命名蓝图'
  return task?.revision > 1 ? title.replace(/\s*·\s*第\s*\d+\s*版\s*$/, '') || title : title
}

export function cleanupTaskLocalState(taskIds = [], storageScopeKey = 'local') {
  for (const id of taskIds) {
    if (!id) continue
    try {
      window.localStorage.removeItem(replyKey({ id }, storageScopeKey))
      window.localStorage.removeItem(playFeedbackKey({ id }, storageScopeKey))
    } catch { /* ignore unavailable localStorage */ }
    saveSampleDraft(id, '')
  }
}

export function RenameTaskDialog({ task, groupCount = 1, onClose, onRenamed, onNotify }) {
  const initialBase = taskShortTitle(task)
  const [title, setTitle] = useState(initialBase)
  const [applyToGroup, setApplyToGroup] = useState(groupCount > 1)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => cancelAnimationFrame(raf)
  }, [])

  async function submit(e) {
    e?.preventDefault?.()
    if (saving) return
    const clean = title.trim()
    if (!clean) {
      setError('请输入新的蓝图名称。')
      inputRef.current?.focus()
      return
    }
    setSaving(true)
    setError('')
    try {
      const res = await apiPatch(`/tasks/${encodeURIComponent(task.id)}`, {
        title: clean,
        applyToGroup: groupCount > 1 ? applyToGroup : false,
      })
      onRenamed?.(res)
      onNotify?.(res.updatedIds?.length > 1
        ? `已重命名为「${clean}」（同步更新 ${res.updatedIds.length} 个版本）。`
        : `已重命名为「${clean}」。`)
      onClose?.()
    } catch (err) {
      setError(err.message || '重命名失败，请稍后重试。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <PanelDialog
      title="重命名蓝图"
      subtitle={`编号 ${task.id}`}
      onClose={saving ? undefined : onClose}
      className="hb-manage-dialog"
    >
      <form className="hb-manage-form" onSubmit={submit}>
        <label className="hb-label" htmlFor="hb-rename-input">蓝图名称</label>
        <input
          ref={inputRef}
          id="hb-rename-input"
          type="text"
          className="hb-input"
          maxLength={100}
          value={title}
          disabled={saving}
          placeholder="输入清晰易懂的蓝图名称"
          onChange={(e) => { setTitle(e.target.value); setError('') }}
        />
        {groupCount > 1 && (
          <label className="hb-switch-row hb-manage-check">
            <input
              type="checkbox"
              checked={applyToGroup}
              disabled={saving}
              onChange={(e) => setApplyToGroup(e.target.checked)}
            />
            <span>同时更新这一组全部 {groupCount} 个历史版本名称</span>
          </label>
        )}
        {error && <p className="hb-start-error" role="alert">{error}</p>}
        <div className="hb-manage-actions">
          <button type="button" className="hb-btn" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="hb-btn hb-btn-primary" disabled={saving || !title.trim()}>
            {saving ? '保存中…' : '保存名称'}
          </button>
        </div>
      </form>
    </PanelDialog>
  )
}

/**
 * Panel-contained delete confirmation dialog (never uses native window.confirm,
 * which is silently blocked in DSH Electron/WebView sandboxes).
 *
 * Supports:
 * - Single version delete (or optional scope toggle when groupTasks.length > 1)
 * - Explicit batch delete (`batchTasks`)
 */
export function DeleteTaskDialog({
  task = null,
  groupTasks = [],
  batchTasks = null,
  defaultDeleteGroup = false,
  storageScopeKey = 'local',
  onClose,
  onDeleted,
  onNotify,
}) {
  const isBatch = Array.isArray(batchTasks) && batchTasks.length > 0
  const hasMultipleVersions = !isBatch && Array.isArray(groupTasks) && groupTasks.length > 1
  const [deleteAllGroup, setDeleteAllGroup] = useState(Boolean(defaultDeleteGroup && hasMultipleVersions))
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  const targets = isBatch
    ? batchTasks
    : (deleteAllGroup && hasMultipleVersions ? groupTasks : (task ? [task] : []))
  const deletableTargets = targets.filter((t) => t && t.status !== 'running' && t.status !== 'stopping')
  const runningTargets = targets.filter((t) => t && (t.status === 'running' || t.status === 'stopping'))

  const dialogTitle = isBatch
    ? `确认批量删除 ${deletableTargets.length} 份蓝图`
    : deleteAllGroup
      ? `删除整组蓝图（共 ${deletableTargets.length} 个版本）`
      : `删除「${taskShortTitle(task)}」`

  async function confirmDelete() {
    if (deleting || deletableTargets.length === 0) return
    setDeleting(true)
    setError('')
    try {
      let deletedIds = []
      let skipped = []
      if (deletableTargets.length === 1) {
        const only = deletableTargets[0]
        await apiDelete(`/tasks/${encodeURIComponent(only.id)}`)
        deletedIds = [only.id]
      } else {
        const res = await apiPost('/tasks/batch-delete', { ids: deletableTargets.map((t) => t.id) })
        deletedIds = Array.isArray(res.deletedIds) ? res.deletedIds : []
        skipped = Array.isArray(res.skipped) ? res.skipped : []
      }
      cleanupTaskLocalState(deletedIds, storageScopeKey)
      await onDeleted?.(deletedIds)
      if (deletedIds.length > 0) {
        onNotify?.(
          skipped.length > 0
            ? `已删除 ${deletedIds.length} 份蓝图（跳过 ${skipped.length} 份运行中或已移除任务）。`
            : deletedIds.length > 1
              ? `已永久删除 ${deletedIds.length} 个蓝图版本。`
              : '已永久删除这份蓝图。',
        )
      } else {
        onNotify?.('没有可删除的蓝图（运行中的任务需先停止）。', true)
      }
      onClose?.()
    } catch (err) {
      setError(err.message || '删除失败，请稍后重试。')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <PanelDialog
      title={dialogTitle}
      onClose={deleting ? undefined : onClose}
      className="hb-manage-dialog"
    >
      <div className="hb-manage-form">
        <div className="hb-manage-warn">
          <IconAlertTriangle size={16} stroke={1.75} className="hb-icon" />
          <div>
            <strong>删除后无法恢复</strong>
            <p>
              {isBatch
                ? `将永久删除所选 ${deletableTargets.length} 个蓝图目录及关联的本机草稿/试玩记录。`
                : deleteAllGroup
                  ? `将永久删除「${taskShortTitle(task)}」下的全部 ${deletableTargets.length} 个历史版本与本机文件。`
                  : `将永久删除第 ${task?.revision || 1} 版（编号 ${task?.id}）及其本机文件，其他历史版本不受影响。`}
            </p>
          </div>
        </div>

        {hasMultipleVersions && (
          <div className="hb-manage-scope" role="radiogroup" aria-label="删除范围">
            <label className={`hb-manage-radio${!deleteAllGroup ? ' is-selected' : ''}`}>
              <input
                type="radio"
                name="hb-del-scope"
                checked={!deleteAllGroup}
                disabled={deleting}
                onChange={() => setDeleteAllGroup(false)}
              />
              <span>
                <strong>仅删除这一版（V{task?.revision || 1}）</strong>
                <small>保留其余 {groupTasks.length - 1} 个历史版本</small>
              </span>
            </label>
            <label className={`hb-manage-radio${deleteAllGroup ? ' is-selected' : ''}`}>
              <input
                type="radio"
                name="hb-del-scope"
                checked={deleteAllGroup}
                disabled={deleting}
                onChange={() => setDeleteAllGroup(true)}
              />
              <span>
                <strong>删除整组蓝图（共 {groupTasks.length} 版）</strong>
                <small>一并清空该蓝图的所有历史修订版本</small>
              </span>
            </label>
          </div>
        )}

        {isBatch && deletableTargets.length > 0 && (
          <ul className="hb-manage-preview-list">
            {deletableTargets.slice(0, 6).map((t) => (
              <li key={t.id}>
                <span>{taskShortTitle(t)}</span>
                <small>V{t.revision || 1}{t.mock ? ' · 离线演示' : ''}</small>
              </li>
            ))}
            {deletableTargets.length > 6 && (
              <li className="is-more">以及其余 {deletableTargets.length - 6} 个版本…</li>
            )}
          </ul>
        )}

        {runningTargets.length > 0 && (
          <p className="hb-meta-muted">
            注：有 {runningTargets.length} 个正在运行中的任务会自动跳过，需先停止后再删除。
          </p>
        )}

        {error && <p className="hb-start-error" role="alert">{error}</p>}

        <div className="hb-manage-actions">
          <button type="button" className="hb-btn" disabled={deleting} onClick={onClose}>取消</button>
          <button
            type="button"
            className="hb-btn hb-btn-danger"
            disabled={deleting || deletableTargets.length === 0}
            onClick={confirmDelete}
          >
            <IconTrash size={14} stroke={1.75} className="hb-icon" />
            {deleting ? '正在删除…' : deletableTargets.length > 1 ? `确认删除 (${deletableTargets.length})` : '确认删除'}
          </button>
        </div>
      </div>
    </PanelDialog>
  )
}
