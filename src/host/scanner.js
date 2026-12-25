import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { ACCEPTANCE, COMPONENTS } from './knowledge.js'

const EXCLUDE_DIRS = new Set([
  '.git', 'node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', 'dist',
  'build', 'out', '.runtime', '.transcripts', '.task_outputs', '.worktrees', '.idea',
  '.vscode', 'archive', '.mypy_cache', '.ruff_cache', 'target', 'vendor',
])
const CODE_EXT = new Set(['.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.go', '.rs', '.java', '.rb', '.kt', '.swift', '.sh'])
const TEXT_EXT = new Set([...CODE_EXT, '.md', '.yaml', '.yml', '.toml', '.json', '.txt', '.cfg', '.ini'])
const MAX_FILE_BYTES = 400_000
const MAX_HITS_PER_COMPONENT = 20
const TEST_PARTS = new Set(['test', 'tests', 'evals', '__tests__'])
const TEST_NAME_RE = /(^test_|_test\.py$|\.test\.|\.spec\.|_test\.go$)/
const CONFIG_NAMES = new Set(['.env.example', 'config.yaml', 'config.example.yaml', 'config.toml', 'settings.yaml', 'pyproject.toml'])

const LLM_SDK_PATTERNS = {
  anthropic: /\bimport anthropic\b|\bfrom anthropic\b|@anthropic-ai\/sdk|Anthropic\(/,
  openai: /\bimport openai\b|\bfrom openai\b|from "openai"|OpenAI\(/,
  'google-genai': /google\.generativeai|google-genai|@google\/generative-ai/,
  langchain: /\blangchain\b/,
  litellm: /\blitellm\b/,
  ollama: /\bollama\b/,
  'deepseek-harness': /@deepseek-ai\/dsh-llm|ctx\.llm\.prepareCall|ctx\.llm\.stream|ctx\.get\??\.\(\s*['"]llm['"]\s*\)|\bllm\??\.prepareCall\(/,
}

const ACCEPTANCE_PATTERNS = {
  runnable: [/if __name__ == .__main__./i, /def main\(/i, /"scripts"\s*:/i, /argparse/i, /click\.command/i, /typer/i],
  fault_tolerant: [/\bretry\b/i, /\btimeout\b/i, /backoff/i, /fallback/i, /except \w+Error/i, /catch \(/i],
  observable: [/\blogging\b/i, /logger\./i, /\bmetrics?\b/i, /trajector/i, /\.jsonl/i, /opentelemetry/i, /prometheus/i],
  testable: [/^tests?\//i, /test_\w+\.py$/i, /\.test\.(ts|js)$/i, /_test\.go$/i, /pytest/i, /\bjest\b/i, /\bvitest\b/i, /node:test/i],
  deployable: [/^Dockerfile$/i, /docker-compose/i, /^Procfile$/i, /^setup\.sh$/i, /^Makefile$/i, /\bdeploy/i, /fly\.toml/i, /vercel\.json/i],
  measurable: [/成功率/i, /准确率/i, /完成率/i, /\blatency\b/i, /\bcost\b/i, /\bkpi\b/i, /success_rate/i, /指标/i],
}

function toPosix(p) {
  return sep === '/' ? p : p.split(sep).join('/')
}

async function safeReadRegularText(filePath, maxBytes) {
  try {
    const info = await lstat(filePath)
    if (info.isSymbolicLink() || !info.isFile()) return null
    if (maxBytes !== undefined && info.size > maxBytes) return null
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function buildTree(root, maxDepth = 3, maxLines = 120) {
  const lines = []
  async function walk(dirPath, depth) {
    if (depth > maxDepth || lines.length >= maxLines) return
    let entries
    try {
      entries = await readdir(dirPath, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => {
      const ad = a.isDirectory() ? 0 : 1
      const bd = b.isDirectory() ? 0 : 1
      if (ad !== bd) return ad - bd
      return a.name.localeCompare(b.name)
    })
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (EXCLUDE_DIRS.has(entry.name) || (entry.name.startsWith('.') && entry.name !== '.env.example' && entry.name !== '.github')) {
        continue
      }
      if (lines.length >= maxLines) {
        lines.push(`${'    '.repeat(depth)}…`)
        return
      }
      const isDir = entry.isDirectory()
      lines.push(`${'    '.repeat(depth)}${entry.name}${isDir ? '/' : ''}`)
      if (isDir) await walk(join(dirPath, entry.name), depth + 1)
    }
  }
  await walk(root, 0)
  return lines.join('\n')
}

async function readDeps(root) {
  const deps = new Set()
  const req = await safeReadRegularText(join(root, 'requirements.txt'))
  if (req !== null) {
    for (const raw of req.split(/\r?\n/)) {
      const line = raw.trim()
      if (line && !line.startsWith('#')) {
        const name = line.split(/[=<>!~ ]/)[0]
        if (name) deps.add(name)
      }
    }
  }
  const pyproject = await safeReadRegularText(join(root, 'pyproject.toml'))
  if (pyproject !== null) {
    const m = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec(pyproject)
    if (m) {
      for (const hit of m[1].matchAll(/"([A-Za-z0-9_.\-]+)/g)) deps.add(hit[1])
    }
  }
  const pkgText = await safeReadRegularText(join(root, 'package.json'))
  if (pkgText !== null) {
    try {
      const data = JSON.parse(pkgText)
      for (const key of ['dependencies', 'devDependencies']) {
        if (data?.[key] && typeof data[key] === 'object') {
          for (const dep of Object.keys(data[key])) deps.add(dep)
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }
  return [...deps].sort()
}

export function inventoryBrief(inv) {
  return {
    file_count: inv.file_count,
    ext_counts: inv.ext_counts,
    dependencies: inv.dependencies.slice(0, 40),
    llm_sdks: Object.fromEntries(Object.entries(inv.llm_sdks).map(([k, v]) => [k, v.slice(0, 3)])),
    config_files: inv.config_files,
    entry_points: inv.entry_points.slice(0, 10),
    components: Object.fromEntries(
      Object.entries(inv.components).map(([k, v]) => [
        k,
        { strength: v.strength, code_files: v.code_files, sample: v.hits.slice(0, 3).map((h) => `${h.file}:${h.line}`) },
      ]),
    ),
    acceptance: inv.acceptance,
  }
}

export async function scanProject(rootInput, { signal, onDirectory } = {}) {
  const root = resolve(rootInput)
  let rootInfo
  try {
    rootInfo = await lstat(root)
  } catch {
    throw Object.assign(new Error(`项目目录不存在：${root}`), { code: 'ENOENT' })
  }
  if (!rootInfo.isDirectory()) {
    throw Object.assign(new Error(`项目目录不存在：${root}`), { code: 'ENOENT' })
  }

  let readme = ''
  for (const name of ['README.md', 'readme.md', 'README.rst', 'README.txt', 'README']) {
    const text = await safeReadRegularText(join(root, name))
    if (text !== null) {
      readme = text.slice(0, 12000)
      break
    }
  }

  const inv = {
    root,
    readme,
    tree: await buildTree(root),
    file_count: 0,
    ext_counts: {},
    dependencies: await readDeps(root),
    llm_sdks: {},
    components: {},
    acceptance: {},
    config_files: [],
    entry_points: [],
    source_digest: '',
  }

  const signals = Object.fromEntries(
    COMPONENTS.map((c) => [c.id, { id: c.id, strength: 'none', code_files: 0, doc_files: 0, hits: [] }]),
  )
  const accEvidence = Object.fromEntries(Object.keys(ACCEPTANCE).map((k) => [k, []]))
  const compCodeFiles = Object.fromEntries(COMPONENTS.map((c) => [c.id, new Set()]))
  const compDocFiles = Object.fromEntries(COMPONENTS.map((c) => [c.id, new Set()]))
  const codeHits = Object.fromEntries(COMPONENTS.map((c) => [c.id, 0]))
  const sourceHash = createHash('sha256')
  let lastDirEmit = 0

  async function walk(dirPath) {
    signal?.throwIfAborted()
    const relDir = toPosix(relative(root, dirPath)) || '.'
    if (onDirectory) {
      const now = Date.now()
      if (now - lastDirEmit >= 60 || relDir === '.') {
        lastDirEmit = now
        onDirectory(relDir, inv.file_count)
      }
    }
    let entries
    try {
      entries = await readdir(dirPath, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const dirs = []
    const files = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (!EXCLUDE_DIRS.has(entry.name) && (!entry.name.startsWith('.') || entry.name === '.github')) {
          dirs.push(entry.name)
        }
      } else if (entry.isFile()) {
        if (!entry.name.startsWith('.') || entry.name === '.env.example') {
          files.push(entry.name)
        }
      }
    }

    for (const name of files) {
      signal?.throwIfAborted()
      const filePath = join(dirPath, name)
      const rel = toPosix(relative(root, filePath))
      const suffix = extname(name)
      inv.ext_counts[suffix] = (inv.ext_counts[suffix] || 0) + 1
      if (CONFIG_NAMES.has(name)) inv.config_files.push(rel)

      for (const key of ['testable', 'deployable']) {
        for (const pat of ACCEPTANCE_PATTERNS[key]) {
          if (pat.test(rel) && accEvidence[key].length < 8) {
            accEvidence[key].push(rel)
            break
          }
        }
      }

      if (!TEXT_EXT.has(suffix)) continue
      const text = await safeReadRegularText(filePath, MAX_FILE_BYTES)
      if (text === null) continue
      inv.file_count += 1
      sourceHash.update(JSON.stringify([rel, text]))

      const parts = rel.split('/')
      const isCode = CODE_EXT.has(suffix)
        && !parts.some((p) => TEST_PARTS.has(p))
        && !TEST_NAME_RE.test(name)

      const lines = text.split(/\r?\n/)
      let isPkgEntry = false
      if (name === 'package.json') {
        try {
          const pkg = JSON.parse(text)
          isPkgEntry = Boolean(pkg?.bin || pkg?.scripts?.start)
        } catch { /* ignore malformed json */ }
      }
      if ((isCode && /if __name__ == .__main__.|def main\(/.test(text)) || isPkgEntry) {
        inv.entry_points.push(rel)
      }

      if (isCode) {
        for (const [sdk, pat] of Object.entries(LLM_SDK_PATTERNS)) {
          for (let i = 0; i < lines.length; i += 1) {
            if (pat.test(lines[i])) {
              if (!inv.llm_sdks[sdk]) inv.llm_sdks[sdk] = []
              inv.llm_sdks[sdk].push(`${rel}:${i + 1}`)
              break
            }
          }
        }
      }

      for (const comp of COMPONENTS) {
        const sig = signals[comp.id]
        let matched = false
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]
          for (const pat of comp.signals) {
            if (pat.test(line)) {
              matched = true
              if (isCode) {
                codeHits[comp.id] += 1
                if (sig.hits.length < MAX_HITS_PER_COMPONENT) {
                  sig.hits.push({ file: rel, line: i + 1, pattern: pat.source, text: line.trim().slice(0, 120) })
                }
              }
              break
            }
          }
        }
        if (matched) (isCode ? compCodeFiles : compDocFiles)[comp.id].add(rel)
      }

      if (isCode) {
        for (const key of ['runnable', 'fault_tolerant', 'observable', 'measurable']) {
          if (accEvidence[key].length >= 8) continue
          for (const pat of ACCEPTANCE_PATTERNS[key]) {
            const m = pat.exec(text)
            if (m) {
              const lineNo = text.slice(0, m.index).split('\n').length
              accEvidence[key].push(`${rel}:${lineNo}`)
              break
            }
          }
        }
      }
    }

    for (const dir of dirs) {
      await walk(join(dirPath, dir))
    }
  }

  await walk(root)

  for (const comp of COMPONENTS) {
    const sig = signals[comp.id]
    sig.code_files = compCodeFiles[comp.id].size
    sig.doc_files = compDocFiles[comp.id].size
    if (sig.code_files >= 2 || codeHits[comp.id] >= 4) sig.strength = 'strong'
    else if (sig.code_files >= 1) sig.strength = 'weak'
    else sig.strength = 'none'
  }
  inv.components = signals
  inv.source_digest = sourceHash.digest('hex')

  const hasReadme = Boolean(inv.readme.trim())
  const hasConfig = inv.config_files.length > 0
  for (const [key, [name]] of Object.entries(ACCEPTANCE)) {
    let ev = accEvidence[key]
    let status
    if (key === 'runnable') {
      const ok = inv.entry_points.length > 0 && hasReadme
      status = ok && hasConfig ? 'pass' : ok ? 'partial' : 'fail'
      ev = [...inv.entry_points.slice(0, 3), ...inv.config_files.slice(0, 3)]
    } else if (key === 'deployable') {
      status = ev.length && hasReadme ? 'pass' : (ev.length || hasReadme) ? 'partial' : 'fail'
    } else {
      status = ev.length >= 2 ? 'pass' : ev.length ? 'partial' : 'fail'
    }
    inv.acceptance[key] = { name, status, evidence: ev.slice(0, 6) }
  }

  return inv
}
