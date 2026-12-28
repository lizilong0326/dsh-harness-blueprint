import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_URL = 'https://github.com/lizilong0326/dsh-harness-blueprint'
const EXTRA_REFS = ['dsh-0.2.3']

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function tryGit(...args) {
  try { return git(...args) } catch { return '' }
}

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v || '').trim())
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
  }
}

function compareSemverDesc(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return String(b).localeCompare(String(a))
  if (pa.major !== pb.major) return pb.major - pa.major
  if (pa.minor !== pb.minor) return pb.minor - pa.minor
  if (pa.patch !== pb.patch) return pb.patch - pa.patch
  if (pa.pre.length === 0 && pb.pre.length > 0) return -1
  if (pa.pre.length > 0 && pb.pre.length === 0) return 1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i++) {
    const ai = pa.pre[i]
    const bi = pb.pre[i]
    if (ai === undefined) return 1
    if (bi === undefined) return -1
    if (ai === bi) continue
    if (typeof ai === 'number' && typeof bi === 'number') return bi - ai
    if (typeof ai === 'number') return 1
    if (typeof bi === 'number') return -1
    return bi.localeCompare(ai)
  }
  return 0
}

function readRefVersion(ref) {
  const commit = tryGit('rev-parse', '--verify', `${ref}^{commit}`).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(commit)) return null
  const pkgRaw = tryGit('show', `${ref}:package.json`)
  if (!pkgRaw) return null
  let pkg
  try { pkg = JSON.parse(pkgRaw) } catch { return null }
  const version = String(pkg.version || '').trim()
  if (!parseSemver(version)) return null
  const tsRaw = tryGit('show', '-s', '--format=%ct', commit)
  const publishTimestamp = Number.parseInt(tsRaw, 10)
  if (!Number.isInteger(publishTimestamp) || publishTimestamp <= 0) return null
  const dshRange = typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.trim()
    ? pkg.engines.dsh.trim()
    : undefined
  return {
    version,
    publishTimestamp,
    source: {
      type: 'git',
      url: REPO_URL,
      commit,
    },
    engines: dshRange ? { dsh: dshRange } : {},
  }
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const zh = JSON.parse(readFileSync(join(ROOT, 'locale/zh.json'), 'utf8'))
const en = JSON.parse(readFileSync(join(ROOT, 'locale/en.json'), 'utf8'))
const iconBase64 = readFileSync(join(ROOT, 'icon.svg')).toString('base64')

const tagRefs = tryGit('tag', '-l', 'v*').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
const candidateRefs = [...tagRefs]
for (const branch of EXTRA_REFS) {
  if (tryGit('rev-parse', '--verify', `refs/heads/${branch}`)) candidateRefs.push(branch)
  else if (tryGit('rev-parse', '--verify', `refs/remotes/origin/${branch}`)) candidateRefs.push(`origin/${branch}`)
}

const byVersion = new Map()
for (const ref of candidateRefs) {
  const entry = readRefVersion(ref)
  if (!entry) continue
  if (!byVersion.has(entry.version)) {
    byVersion.set(entry.version, entry)
  }
}

const versions = [...byVersion.values()].sort((a, b) => compareSemverDesc(a.version, b.version))
if (versions.length === 0) {
  console.error('No tagged release versions found; tag at least one vX.Y.Z release first.')
  process.exit(1)
}

const index = {
  format: 1,
  title: {
    en: 'Harness Blueprint Plugin Index',
    zh: '产品蓝图工作台插件索引',
  },
  description: {
    en: 'Official GitHub plugin market index for dsh-harness-blueprint with multi-version DeepSeek Harness compatibility and native one-click updates.',
    zh: '产品蓝图工作台官方 GitHub 插件索引，按 DeepSeek Harness 底座版本自动匹配兼容版本并支持原生一键升级。',
  },
  metadata: {
    categories: {
      workbench: {
        title: {
          en: 'Workbench',
          zh: '工作台',
        },
      },
    },
    labels: {
      blueprint: { title: { en: 'Product Blueprint', zh: '产品蓝图' } },
      audit: { title: { en: 'Code Audit', zh: '代码体检' } },
      'offline-demo': { title: { en: 'Offline Demo', zh: '离线演示' } },
    },
  },
  plugins: [
    {
      name: String(pkg.name || 'dsh-harness-blueprint'),
      title: {
        en: en?.meta?.title || 'Harness Blueprint Workbench',
        zh: zh?.meta?.title || '产品蓝图工作台',
      },
      description: {
        en: en?.meta?.description || 'Turn an idea, PRD, or existing codebase into a 7-layer Agent product blueprint.',
        zh: zh?.meta?.description || '将点子、PRD 或已有代码推导为可落地的 7 层 Agent 产品方案与差距报告。',
      },
      icon: `data:image/svg+xml;base64,${iconBase64}`,
      author: 'lizilong0326',
      homepage: REPO_URL,
      repository: {
        url: REPO_URL,
      },
      metadata: {
        category: 'workbench',
        keywords: [
          ...(Array.isArray(pkg.keywords) ? pkg.keywords : []),
          '产品蓝图',
          'PRD',
          '代码体检',
        ],
        labels: ['blueprint', 'audit', 'offline-demo'],
      },
      versions,
    },
  ],
}

const outPath = join(ROOT, 'index.json')
writeFileSync(outPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`Generated ${outPath} with ${versions.length} versions: ${versions.map((v) => `${v.version} (${v.engines.dsh || '*'})`).join(', ')}`)
