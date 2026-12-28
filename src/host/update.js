import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PACKAGE_ROOT } from './knowledge.js'
import { deploymentMode } from './scope.js'

const CACHE_TTL_MS = 30 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 4000
const DSH_CORE_PACKAGES = [
  '@deepseek-ai/dsh-app-boot',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh',
]

function buildCliUpdateCommand(installSpec, platform = process.platform) {
  const spec = String(installSpec || 'github:lizilong0326/dsh-harness-blueprint').trim()
  if (platform === 'darwin') {
    return `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "${spec}"`
  }
  return `dsh plugin --profile desktop add "${spec}"`
}

let pkgCache = null
let runtimeVerCache = undefined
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
  const pre = m[4] || ''
  const preParts = pre
    ? pre.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : []
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre,
    preParts,
    normalized: `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${pre ? `-${pre}` : ''}`,
  }
}

export function compareSemver(a, b) {
  const pa = typeof a === 'object' && a?.preParts ? a : parseSemver(a)
  const pb = typeof b === 'object' && b?.preParts ? b : parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (pa.preParts.length === 0 && pb.preParts.length > 0) return 1
  if (pa.preParts.length > 0 && pb.preParts.length === 0) return -1
  const len = Math.max(pa.preParts.length, pb.preParts.length)
  for (let i = 0; i < len; i++) {
    const ai = pa.preParts[i]
    const bi = pb.preParts[i]
    if (ai === undefined) return -1
    if (bi === undefined) return 1
    if (ai === bi) continue
    const aNum = typeof ai === 'number'
    const bNum = typeof bi === 'number'
    if (aNum && bNum) return ai > bi ? 1 : -1
    // SemVer 2.0.0: numeric identifiers always have lower precedence than non-numeric identifiers
    if (aNum && !bNum) return -1
    if (!aNum && bNum) return 1
    return ai > bi ? 1 : -1
  }
  return 0
}

function parsePartialSemver(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '')
  const exact = parseSemver(s)
  if (exact) return { ...exact, parts: 3 }
  const m2 = /^(\d+)\.(\d+)$/.exec(s)
  if (m2) return { major: Number(m2[1]), minor: Number(m2[2]), patch: 0, pre: '', preParts: [], parts: 2 }
  const m1 = /^(\d+)$/.exec(s)
  if (m1) return { major: Number(m1[1]), minor: 0, patch: 0, pre: '', preParts: [], parts: 1 }
  return null
}

function matchComparator(ver, token) {
  if (!token || token === '*' || token === 'x' || token === 'X') return true
  const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token)
  if (!m) return false
  const op = m[1] || '='
  const target = parsePartialSemver(m[2])
  if (!target) return false

  if (op === '^') {
    if (compareSemver(ver, target) < 0) return false
    let upper
    if (target.major > 0) upper = parseSemver(`${target.major + 1}.0.0-0`)
    else if (target.minor > 0 || target.parts === 2) upper = parseSemver(`0.${target.minor + 1}.0-0`)
    else if (target.parts === 1) upper = parseSemver('1.0.0-0')
    else upper = parseSemver(`0.0.${target.patch + 1}-0`)
    return compareSemver(ver, upper) < 0
  }

  if (op === '~') {
    if (compareSemver(ver, target) < 0) return false
    const upper = target.parts === 1
      ? parseSemver(`${target.major + 1}.0.0-0`)
      : parseSemver(`${target.major}.${target.minor + 1}.0-0`)
    return compareSemver(ver, upper) < 0
  }

  const cmp = compareSemver(ver, target)
  if (op === '>=') return cmp >= 0
  if (op === '<=') return cmp <= 0
  if (op === '>') return cmp > 0
  if (op === '<') return cmp < 0
  return cmp === 0
}

/**
 * Evaluates a SemVer range matching DSH app-boot semantics (`{ includePrerelease: true }`).
 * Absent/empty range means any DSH version; `workspace:` ranges are unmet.
 */
export function satisfiesDshRange(runtimeVersion, range) {
  if (range === undefined || range === null) return true
  const raw = String(range).trim()
  if (!raw) return true
  if (raw.startsWith('workspace:')) return false
  const ver = parseSemver(runtimeVersion)
  if (!ver) return false

  const orGroups = raw.split('||').map((g) => g.trim()).filter(Boolean)
  if (orGroups.length === 0) return false
  return orGroups.some((group) => {
    const normalized = group.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
    const tokens = normalized.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    return tokens.every((tok) => matchComparator(ver, tok))
  })
}

export function detectDshRuntimeVersion({ ctx = null, config = {}, dshVersion = null } = {}) {
  const explicit = dshVersion || config?.dshVersion || process.env.DSH_RUNTIME_VERSION || process.env.DSH_VERSION
  if (explicit && parseSemver(explicit)) return parseSemver(explicit).normalized

  // 1. Check Cordis pluginPackages service when hosted inside real DeepSeek Harness
  try {
    const pluginPackages = ctx?.get?.('pluginPackages')
    if (pluginPackages) {
      for (const pkgName of DSH_CORE_PACKAGES) {
        const found = pluginPackages.packageOf?.(pkgName)
          || pluginPackages.packageOf?.(pkgName, 'installation')
          || pluginPackages.get?.(pkgName)
        if (found?.version && parseSemver(found.version)) {
          return parseSemver(found.version).normalized
        }
      }
    }
  } catch { /* ignore */ }

  if (runtimeVerCache !== undefined) return runtimeVerCache

  // 2. Fallback: inspect DSH core package.json via Node module resolution from host entrypoint
  const anchors = [process.argv?.[1], import.meta.url].filter(Boolean)
  for (const anchor of anchors) {
    try {
      const req = createRequire(anchor)
      for (const pkgName of DSH_CORE_PACKAGES) {
        try {
          const pkgJson = req(`${pkgName}/package.json`)
          if (pkgJson?.version && parseSemver(pkgJson.version)) {
            runtimeVerCache = parseSemver(pkgJson.version).normalized
            return runtimeVerCache
          }
        } catch { /* try next package */ }
      }
    } catch { /* try next anchor */ }
  }

  runtimeVerCache = null
  return null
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
  runtimeVerCache = undefined
}

function selectCompatibleMarketVersion(versions, dshRuntimeVersion) {
  const valid = (Array.isArray(versions) ? versions : [])
    .map((v) => ({ raw: v, parsed: parseSemver(v?.version) }))
    .filter((item) => item.parsed)
    .sort((a, b) => compareSemver(b.parsed, a.parsed))

  const latestOverall = valid[0] || null
  const compatible = dshRuntimeVersion
    ? valid.filter((item) => satisfiesDshRange(dshRuntimeVersion, item.raw?.engines?.dsh))
    : valid

  // Mirror dsh-plugin-market default selection: highest compatible stable version, else highest compatible prerelease
  const best = compatible.find((item) => item.parsed.preParts.length === 0) || compatible[0] || null
  return { best, latestOverall }
}

export async function checkForPluginUpdate({
  ctx = null,
  config = {},
  currentVersion,
  dshVersion = null,
  repoUrl,
  updateCheckUrl,
  marketIndexUrl,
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

  const dshRuntimeVersion = detectDshRuntimeVersion({ ctx, config, dshVersion })
  const customUrl = String(updateCheckUrl || config.updateCheckUrl || process.env.DSH_BLUEPRINT_UPDATE_URL || '').trim()
  const customIndexUrl = String(marketIndexUrl || config.marketIndexUrl || process.env.DSH_BLUEPRINT_INDEX_URL || '').trim()
  const repo = String(repoUrl || config.repositoryUrl || meta.repositoryUrl || '').trim()
  const gh = parseGithubSlug(repo)
  const cacheKey = `${curVer}|${dshRuntimeVersion || ''}|${customUrl || customIndexUrl || gh?.slug || ''}`

  if (!force) {
    const cached = updateCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload
    }
  }

  let best = null
  let indexResolved = false
  let incompatibleLatest = null
  const consider = (candidate) => {
    if (!candidate?.latestVersion || !parseSemver(candidate.latestVersion)) return
    if (dshRuntimeVersion && candidate.enginesDsh && !satisfiesDshRange(dshRuntimeVersion, candidate.enginesDsh)) {
      if (!incompatibleLatest || compareSemver(candidate.latestVersion, incompatibleLatest) > 0) {
        incompatibleLatest = candidate.latestVersion
      }
      return
    }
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
          enginesDsh: data.engines?.dsh || data.dshRange || undefined,
        })
      }
    }
  } else {
    // 1. Primary path: read DSH plugin market index.json and filter strictly by running DSH version
    const indexUrl = customIndexUrl || (gh ? `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/main/index.json` : '')
    if (indexUrl) {
      const market = await fetchJsonSafe(indexUrl, { fetchFn, timeoutMs })
      const entry = Array.isArray(market?.plugins)
        ? market.plugins.find((p) => p?.name === meta.name) || market.plugins[0]
        : null
      if (entry && Array.isArray(entry.versions) && entry.versions.length > 0) {
        indexResolved = true
        const { best: picked, latestOverall } = selectCompatibleMarketVersion(entry.versions, dshRuntimeVersion)
        if (latestOverall && (!picked || compareSemver(latestOverall.parsed, picked.parsed) > 0)) {
          incompatibleLatest = latestOverall.parsed.normalized
        }
        if (picked) {
          const ver = picked.parsed.normalized
          const src = picked.raw.source || {}
          let releaseNotes = ''
          let releaseUrl = gh ? `https://github.com/${gh.slug}` : String(entry.homepage || '')
          let publishedAt = Number.isInteger(picked.raw.publishTimestamp)
            ? new Date(picked.raw.publishTimestamp * 1000).toISOString()
            : ''
          let tag = `v${ver}`
          let installSpec = ''

          // Only enrich with GitHub Release notes when this compatible version is actually newer than current
          if (gh && compareSemver(ver, curVer) > 0) {
            const rel = await fetchJsonSafe(
              `https://api.github.com/repos/${gh.owner}/${gh.repo}/releases/tags/v${ver}`,
              { fetchFn, timeoutMs, headers: { accept: 'application/vnd.github+json' } },
            )
            if (rel && typeof rel === 'object' && !rel.draft) {
              releaseNotes = String(rel.body || '').trim().slice(0, 1200)
              releaseUrl = String(rel.html_url || `https://github.com/${gh.slug}/releases/tag/v${ver}`)
              if (rel.published_at) publishedAt = String(rel.published_at)
              installSpec = `github:${gh.slug}#${rel.tag_name || `v${ver}`}`
            }
          }

          if (!installSpec) {
            if (src.type === 'npm') {
              installSpec = `${meta.name}@${ver}`
            } else if (src.type === 'git' && src.commit && gh) {
              installSpec = `github:${gh.slug}#${src.commit}`
            } else if (gh) {
              installSpec = `github:${gh.slug}#v${ver}`
            }
          }

          best = {
            latestVersion: ver,
            tag,
            releaseNotes,
            releaseUrl,
            publishedAt,
            installSpec,
            enginesDsh: picked.raw?.engines?.dsh,
          }
        }
      }
    }

    // 2. Fallback when index.json is absent: GitHub Releases + main package.json
    if (!indexResolved && gh) {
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
            enginesDsh: rawPkg.engines?.dsh,
          })
        }
      }
    }
  }

  if (!best && !indexResolved) {
    const failedPayload = {
      ok: false,
      hasUpdate: false,
      currentVersion: curVer,
      latestVersion: curVer,
      ...(dshRuntimeVersion ? { dshRuntimeVersion } : {}),
      checkedAt,
    }
    updateCache.set(cacheKey, { expiresAt: Date.now() + 3 * 60 * 1000, payload: failedPayload })
    return failedPayload
  }

  const latestVersion = best?.latestVersion || curVer
  const hasUpdate = Boolean(best && compareSemver(latestVersion, curVer) > 0)
  const payload = {
    ok: true,
    hasUpdate,
    currentVersion: curVer,
    latestVersion,
    tag: best?.tag || `v${curVer}`,
    releaseNotes: best?.releaseNotes || '',
    releaseUrl: best?.releaseUrl || (gh ? `https://github.com/${gh.slug}` : ''),
    publishedAt: best?.publishedAt || '',
    installSpec: best?.installSpec || '',
    cliCommand: buildCliUpdateCommand(best?.installSpec),
    ...(dshRuntimeVersion ? { dshRuntimeVersion } : {}),
    ...(incompatibleLatest ? { incompatibleLatest } : {}),
    checkedAt,
  }
  updateCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload })
  return payload
}
