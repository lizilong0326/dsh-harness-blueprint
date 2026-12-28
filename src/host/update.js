import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from './knowledge.js'
import { deploymentMode } from './scope.js'

const CACHE_TTL_MS = 30 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 4000

function buildCliUpdateCommand(installSpec, platform = process.platform) {
  const spec = String(installSpec || 'github:lizilong0326/dsh-harness-blueprint').trim()
  if (platform === 'darwin') {
    return `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "${spec}"`
  }
  return `dsh plugin --profile desktop add "${spec}"`
}

let pkgCache = null
let updateCache = new Map() // cacheKey -> { expiresAt, payload }

export function readPackageMeta() {
  if (!pkgCache) {
    try {
      const raw = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
      pkgCache = {
        name: String(raw.name || 'dsh-harness-blueprint'),
        version: String(raw.version || '1.0.0'),
        repositoryUrl: typeof raw.repository === 'string' ? raw.repository : String(raw.repository?.url || ''),
      }
    } catch {
      pkgCache = { name: 'dsh-harness-blueprint', version: '1.0.0', repositoryUrl: '' }
    }
  }
  return pkgCache
}

export function parseSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '')
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] || '',
    normalized: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4] ? `-${m[4]}` : ''}`,
  }
}

export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (!pa.pre && pb.pre) return 1
  if (pa.pre && !pb.pre) return -1
  if (pa.pre === pb.pre) return 0
  return pa.pre > pb.pre ? 1 : -1
}

export function parseGithubSlug(repoUrl) {
  const raw = String(repoUrl || '').trim()
  if (!raw) return null
  let m = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:#.*)?$/.exec(raw)
  if (m) return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` }
  m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(raw)
  if (m) return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` }
  return null
}

async function fetchJsonSafe(url, { fetchFn = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, headers = {} } = {}) {
  if (typeof fetchFn !== 'function') return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const resp = await fetchFn(url, {
      method: 'GET',
      headers: {
        'user-agent': 'dsh-harness-blueprint-updater',
        accept: 'application/json',
        ...headers,
      },
      signal: controller.signal,
    })
    if (!resp || !resp.ok) return null
    return await resp.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function clearUpdateCache() {
  updateCache.clear()
}

export async function checkForPluginUpdate({
  config = {},
  currentVersion,
  repoUrl,
  updateCheckUrl,
  force = false,
  fetchFn = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const meta = readPackageMeta()
  const curVer = String(currentVersion || meta.version || '1.0.0')
  const checkedAt = Date.now()

  const envDisabled = String(process.env.DSH_BLUEPRINT_UPDATE_CHECK || '').trim() === '0'
  let isHosted = false
  try { isHosted = deploymentMode(config) === 'hosted' } catch { isHosted = false }
  if (config.updateCheck === false || envDisabled || isHosted) {
    return {
      ok: true,
      disabled: true,
      hasUpdate: false,
      currentVersion: curVer,
      latestVersion: curVer,
      checkedAt,
    }
  }

  const customUrl = String(updateCheckUrl || config.updateCheckUrl || process.env.DSH_BLUEPRINT_UPDATE_URL || '').trim()
  const repo = String(repoUrl || config.repositoryUrl || meta.repositoryUrl || '').trim()
  const gh = parseGithubSlug(repo)
  const cacheKey = `${curVer}|${customUrl || gh?.slug || ''}`

  if (!force) {
    const cached = updateCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload
    }
  }

  let best = null
  const consider = (candidate) => {
    if (!candidate?.latestVersion || !parseSemver(candidate.latestVersion)) return
    if (!best || compareSemver(candidate.latestVersion, best.latestVersion) > 0) {
      best = candidate
    }
  }

  if (customUrl) {
    const data = await fetchJsonSafe(customUrl, { fetchFn, timeoutMs })
    if (data && typeof data === 'object') {
      const ver = data.version || data.tag_name || data.latestVersion
      const parsed = parseSemver(ver)
      if (parsed) {
        consider({
          latestVersion: parsed.normalized,
          tag: data.tag_name || `v${parsed.normalized}`,
          releaseNotes: String(data.notes || data.body || '').trim().slice(0, 1200),
          releaseUrl: String(data.releaseUrl || data.html_url || '').trim(),
          publishedAt: data.publishedAt || data.published_at || '',
          installSpec: String(data.installSpec || (gh ? `github:${gh.slug}#v${parsed.normalized}` : '')).trim(),
        })
      }
    }
  } else if (gh) {
    // 1. Check latest GitHub Release first (includes changelog notes + tagged install spec)
    const release = await fetchJsonSafe(
      `https://api.github.com/repos/${gh.owner}/${gh.repo}/releases/latest`,
      { fetchFn, timeoutMs, headers: { accept: 'application/vnd.github+json' } },
    )
    if (release && typeof release === 'object' && !release.draft && !release.prerelease) {
      const parsed = parseSemver(release.tag_name || release.name)
      if (parsed) {
        const tag = String(release.tag_name || `v${parsed.normalized}`).trim()
        consider({
          latestVersion: parsed.normalized,
          tag,
          releaseNotes: String(release.body || '').trim().slice(0, 1200),
          releaseUrl: String(release.html_url || `https://github.com/${gh.slug}/releases/tag/${tag}`),
          publishedAt: String(release.published_at || ''),
          installSpec: `github:${gh.slug}#${tag}`,
        })
      }
    }

    // 2. Also check main branch package.json so pushing a bumped version without creating a Release still notifies!
    const rawPkg = await fetchJsonSafe(
      `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/main/package.json`,
      { fetchFn, timeoutMs },
    )
    if (rawPkg && typeof rawPkg === 'object') {
      const parsed = parseSemver(rawPkg.version)
      if (parsed) {
        consider({
          latestVersion: parsed.normalized,
          tag: `v${parsed.normalized}`,
          releaseNotes: '',
          releaseUrl: `https://github.com/${gh.slug}`,
          publishedAt: '',
          installSpec: `github:${gh.slug}#main`,
        })
      }
    }
  }

  if (!best) {
    const failedPayload = {
      ok: false,
      hasUpdate: false,
      currentVersion: curVer,
      latestVersion: curVer,
      checkedAt,
    }
    // Cache failures briefly (3 min) to avoid spamming unreachable networks
    updateCache.set(cacheKey, { expiresAt: Date.now() + 3 * 60 * 1000, payload: failedPayload })
    return failedPayload
  }

  const hasUpdate = compareSemver(best.latestVersion, curVer) > 0
  const payload = {
    ok: true,
    hasUpdate,
    currentVersion: curVer,
    latestVersion: best.latestVersion,
    tag: best.tag,
    releaseNotes: best.releaseNotes,
    releaseUrl: best.releaseUrl,
    publishedAt: best.publishedAt,
    installSpec: best.installSpec,
    cliCommand: buildCliUpdateCommand(best.installSpec),
    checkedAt,
  }
  updateCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload })
  return payload
}
