import React, { useMemo, useState } from 'react'
import { IconArrowUpRight } from '@tabler/icons-react'
import { SearchIcon } from '../components/Icons.jsx'

const DOMAINS = ['全部', '行动域', '约束域', '认知域', '上下文域', '协作域', '编排域']

const EXAMPLES = {
  s01: '让 AI 根据上一步的结果决定下一步，直到完成任务。',
  s02: '让 AI 调用工具，比如查订单、读文件或搜索资料。',
  s03: '给操作设权限，比如对外发送前先请你确认。',
  s04: '在操作前后自动做检查，或记录谁在什么时候用了什么工具。',
  s05: '把复杂需求拆成步骤，随时查看哪些已完成。',
  s06: '把独立工作交给另一个助手，主对话只接收结果。',
  s07: '需要时再读取对应的专业指南，比如写周报时加载团队模板。',
  s08: '把很长的对话压缩成摘要，为后续讨论留出空间。',
  s09: '让 AI 在下次对话中记住你的偏好和之前的决定。',
  s10: '保存任务和依赖关系，中断后能接着上次的进度做。',
  s11: '让耗时的工作在后台运行，等待时可以继续对话。',
  s12: '按时间自动启动任务，比如每周一整理竞品简报。',
  s13: '让多个助手在各自的工作区分工协作，互不干扰。',
  s14: '通过 MCP 连接已有的外部工具，比如团队知识库。',
  s15: '把工具、权限、记忆等能力接到同一套执行流程里。',
  s16: '把固定的步骤写成可重复执行的流程，比如先检查再交付。',
  s17: '按事先定好的验收条件检查结果，判断是否需要继续。',
}

export function LibraryView({ components = [], onOpenComponent }) {
  const [domain, setDomain] = useState('全部')
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return components.filter((c) => {
      if (domain !== '全部' && c.domain !== domain) return false
      if (!q) return true
      return (
        c.id.toLowerCase().includes(q)
        || c.name.toLowerCase().includes(q)
        || c.one_liner.toLowerCase().includes(q)
        || c.domain.includes(q)
        || c.when?.toLowerCase().includes(q)
        || EXAMPLES[c.id]?.toLowerCase().includes(q)
        || c.folder.toLowerCase().includes(q)
        || (c.dshPackages || []).some((p) => p.toLowerCase().includes(q))
      )
    })
  }, [components, domain, query])

  return (
    <div className="hb-container">
      <div className="hb-page-head">
        <div>
          <h1>能力百科</h1>
          <p>蓝图工作台会从这 {components.length} 项 AI 助手能力中自动选出首版必选与二期预留项。点开可看通俗说明、适用场景和参考代码。</p>
        </div>
      </div>

      <div className="hb-toolbar">
        <div className="hb-seg hb-seg-wrap" role="group" aria-label="按功能域筛选">
          {DOMAINS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={domain === d}
              className={`hb-seg-btn ${domain === d ? 'is-active' : ''}`}
              onClick={() => setDomain(d)}
            >
              {d}
            </button>
          ))}
        </div>
        <div className="hb-search">
          <SearchIcon />
          <input
            className="hb-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索用途、组件或插件包名…"
            aria-label="搜索组件"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="hb-empty">没有匹配的组件。</div>
      ) : (
        <div className="hb-grid">
          {filtered.map((c) => (
            <button key={c.id} type="button" className="hb-lib-card" onClick={() => onOpenComponent(c.id)}>
              <span className="hb-task-card-top">
                <span>{c.id.toUpperCase()} · {c.domain}</span>
                {c.always && <span className="hb-badge is-running">基础必选</span>}
              </span>
              <strong>{c.name}</strong>
              <span className="hb-purpose">{EXAMPLES[c.id] || c.one_liner}</span>
              <span className="hb-lib-more">查看组件 <IconArrowUpRight size={14} stroke={1.75} className="hb-icon" /></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
