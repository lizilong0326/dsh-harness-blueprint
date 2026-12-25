import React, { useState } from 'react'
import {
  IconArrowRight,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconRefresh,
} from '@tabler/icons-react'
import { PanelDialog } from './PanelOverlay.jsx'

async function copyToClipboard(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'absolute'
    ta.style.left = '-9999px'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')

export function UpdateDialog({
  info,
  checking = false,
  onRecheck,
  onDismissVersion,
  onClose,
  onNotify,
}) {
  const [copiedKey, setCopiedKey] = useState('')
  if (!info) return null

  const copy = async (key, value, label) => {
    const ok = await copyToClipboard(value)
    if (ok) {
      setCopiedKey(key)
      onNotify?.(`已复制${label}`)
      setTimeout(() => setCopiedKey((cur) => (cur === key ? '' : cur)), 2000)
    } else {
      onNotify?.('复制失败，请手动选中复制。', true)
    }
  }

  return (
    <PanelDialog
      title={info.hasUpdate ? `发现新版本 v${info.latestVersion}` : '当前已是最新版本'}
      subtitle={info.hasUpdate ? '粘贴下方地址到 DeepSeek Harness 即可一键升级，历史蓝图不会丢失' : `当前版本 v${info.currentVersion}`}
      onClose={onClose}
      className="hb-manage-dialog hb-update-dialog"
    >
      <div className="hb-update-body">
        <div className="hb-update-ver-row">
          <span className="hb-update-ver-pill">当前 v{info.currentVersion}</span>
          <IconArrowRight size={14} stroke={1.75} className="hb-icon hb-update-ver-arrow" />
          <span className={`hb-update-ver-pill${info.hasUpdate ? ' is-new' : ''}`}>
            最新 v{info.latestVersion || info.currentVersion}
          </span>
          {info.releaseUrl && (
            <a
              className="hb-update-link"
              href={info.releaseUrl}
              target="_blank"
              rel="noreferrer"
            >
              <span>更新说明</span>
              <IconExternalLink size={13} stroke={1.75} className="hb-icon" />
            </a>
          )}
        </div>

        {info.releaseNotes && (
          <div className="hb-update-notes" aria-label="本版更新内容">
            {info.releaseNotes}
          </div>
        )}

        {info.hasUpdate && info.installSpec && (
          <div className="hb-update-section">
            <strong>方式一：DSH 界面一键升级（推荐）</strong>
            <div className="hb-update-copy-box">
              <code>{info.installSpec}</code>
              <button
                type="button"
                className="hb-btn hb-btn-primary hb-btn-sm"
                onClick={() => copy('spec', info.installSpec, '更新地址')}
              >
                {copiedKey === 'spec'
                  ? <><IconCheck size={14} stroke={1.75} className="hb-icon" />已复制</>
                  : <><IconCopy size={14} stroke={1.75} className="hb-icon" />复制地址</>}
              </button>
            </div>
            <ol className="hb-update-steps">
              <li>打开 DeepSeek Harness 左侧 <strong>「插件」</strong> → 点击右上角 <strong>「+ 添加插件」</strong></li>
              <li>把上方地址粘贴到弹窗<strong>最上面的大输入框</strong>（「安装源」保持默认，不要填到自定义地址里）</li>
              <li>
                {IS_MAC
                  ? <>安装完成后按 <strong>⌘Q</strong> 彻底退出并重新打开 DeepSeek Harness 即可生效</>
                  : <>安装完成后彻底退出并重新打开 DeepSeek Harness 即可生效（Windows 请右键右下角系统托盘图标彻底退出）</>}
              </li>
            </ol>
          </div>
        )}

        {info.hasUpdate && info.cliCommand && (
          <details className="hb-update-cli">
            <summary>方式二：使用终端命令一键更新</summary>
            <div className="hb-update-copy-box">
              <code>{info.cliCommand}</code>
              <button
                type="button"
                className="hb-btn hb-btn-sm"
                onClick={() => copy('cli', info.cliCommand, '更新命令')}
              >
                {copiedKey === 'cli'
                  ? <><IconCheck size={14} stroke={1.75} className="hb-icon" />已复制</>
                  : <><IconCopy size={14} stroke={1.75} className="hb-icon" />复制</>}
              </button>
            </div>
          </details>
        )}

        <div className="hb-update-foot">
          <div className="hb-update-foot-left">
            <button
              type="button"
              className="hb-btn hb-btn-ghost hb-btn-sm"
              disabled={checking}
              onClick={onRecheck}
            >
              <IconRefresh size={14} stroke={1.75} className="hb-icon" />
              {checking ? '检查中…' : '重新检查'}
            </button>
            {info.hasUpdate && onDismissVersion && (
              <button
                type="button"
                className="hb-btn hb-btn-ghost hb-btn-sm"
                onClick={() => {
                  onDismissVersion(info.latestVersion)
                  onClose?.()
                }}
              >
                忽略此版本
              </button>
            )}
          </div>
          <button type="button" className="hb-btn hb-btn-sm" onClick={onClose}>关闭</button>
        </div>
      </div>
    </PanelDialog>
  )
}
