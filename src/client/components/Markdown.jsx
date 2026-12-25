import React from 'react'
import { ExternalIcon } from './Icons.jsx'

function renderInline(text, keyPrefix) {
  const nodes = []
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)/g
  let last = 0
  let match
  let idx = 0
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    if (match[1] !== undefined) {
      nodes.push(<code key={`${keyPrefix}-c${idx}`}>{match[1]}</code>)
    } else if (match[2] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b${idx}`}>{match[2]}</strong>)
    } else if (match[3] !== undefined) {
      nodes.push(
        <span key={`${keyPrefix}-img${idx}`} className="hb-md-img-cap">
          图示：{match[3] || match[4]}
        </span>,
      )
    } else if (match[5] !== undefined) {
      const href = match[6]
      if (/^https?:\/\/[^\s)]+$/.test(href)) {
        nodes.push(
          <a key={`${keyPrefix}-a${idx}`} href={href} target="_blank" rel="noopener noreferrer">
            {match[5]} <ExternalIcon size={12} className="hb-icon-inline" />
          </a>,
        )
      } else {
        nodes.push(<code key={`${keyPrefix}-rl${idx}`}>{match[5]}</code>)
      }
    }
    last = re.lastIndex
    idx += 1
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

const splitCells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

export function Markdown({ source }) {
  if (!source) return null
  const lines = String(source).replace(/\r/g, '').split('\n')
  const blocks = []
  let i = 0
  let k = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    if (/^```/.test(line)) {
      const lang = line.slice(3).trim().toLowerCase()
      const code = []
      i += 1
      while (i < lines.length && !/^```/.test(lines[i])) {
        code.push(lines[i])
        i += 1
      }
      i += 1
      const pre = <pre key={`pre-${k}`}><code>{code.join('\n')}</code></pre>
      if (lang === 'mermaid') {
        blocks.push(
          <details key={`m-${k}`} className="hb-mermaid-details">
            <summary>查看 Mermaid 架构图源码（可复制到支持 Mermaid 的工具，或切换上方「7 层架构」标签查看）</summary>
            {pre}
          </details>,
        )
      } else {
        blocks.push(pre)
      }
      k += 1
      continue
    }

    const heading = /^(#{1,6})\s+(.+)/.exec(line)
    if (heading) {
      const Tag = `h${heading[1].length}`
      blocks.push(<Tag key={`h-${k}`}>{renderInline(heading[2], `h${k}`)}</Tag>)
      i += 1
      k += 1
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const headers = splitCells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitCells(lines[i]))
        i += 1
      }
      blocks.push(
        <div key={`t-${k}`} className="hb-table-wrap">
          <table>
            <thead>
              <tr>{headers.map((c, ci) => <th key={ci}>{renderInline(c, `th${k}-${ci}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((c, ci) => {
                    const plain = c.replace(/[*`]/g, '').trim()
                    const short = plain.length > 0 && plain.length <= 12 && !plain.includes('，') && !plain.includes('。')
                    return (
                      <td key={ci} className={short ? 'hb-td-nowrap' : undefined}>
                        {renderInline(c, `td${k}-${ri}-${ci}`)}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      k += 1
      continue
    }

    if (/^>/.test(line)) {
      const quote = []
      while (i < lines.length && /^>/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push(
        <blockquote key={`q-${k}`}>
          {quote.map((ql, qi) => (
            <React.Fragment key={qi}>
              {qi > 0 && <br />}
              {renderInline(ql, `q${k}-${qi}`)}
            </React.Fragment>
          ))}
        </blockquote>,
      )
      k += 1
      continue
    }

    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const re = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/
      const items = []
      while (i < lines.length && re.test(lines[i])) {
        items.push(lines[i].replace(re, ''))
        i += 1
      }
      const ListTag = ordered ? 'ol' : 'ul'
      blocks.push(
        <ListTag key={`l-${k}`}>
          {items.map((it, ii) => <li key={ii}>{renderInline(it, `l${k}-${ii}`)}</li>)}
        </ListTag>,
      )
      k += 1
      continue
    }

    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${k}`} />)
      i += 1
      k += 1
      continue
    }

    blocks.push(<p key={`p-${k}`}>{renderInline(line, `p${k}`)}</p>)
    i += 1
    k += 1
  }

  return <div className="hb-prose">{blocks}</div>
}
