import { createHash } from 'node:crypto'

/**
 * AgentOS-ready multi-tenant & deployment-mode scope abstraction.
 *
 * - Official local DSH (default): mode = 'local', tenantId = 'local', userId = 'owner'.
 * - Future AgentOS DSH Web (hosted): config.deploymentMode === 'hosted' (or env
 *   DSH_BLUEPRINT_MODE=hosted). Resolves tenant/user from DSH peer principal or
 *   gateway headers, isolates task storage & settings per user, and blocks arbitrary
 *   host filesystem scanning/importing.
 */

function encodeStorageSegment(raw, fallback) {
  const value = String(raw ?? '').trim()
  if (!value) return fallback
  // Preserve clean plain-ASCII IDs backwards-compatibly; collision-proof hash anything else (non-ASCII, @, spaces, __, >64 chars)
  if (/^[a-zA-Z0-9._-]{1,64}$/.test(value) && !value.includes('__') && value !== '.' && value !== '..') {
    return value
  }
  const prefix = value.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 24) || fallback
  const hash = createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12)
  return `${prefix}__${hash}`
}

function cleanRole(raw) {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 32)
  return clean || 'member'
}

export function deploymentMode(config = {}) {
  const raw = String(config.deploymentMode || process.env.DSH_BLUEPRINT_MODE || 'local').trim().toLowerCase()
  if (!raw || raw === 'local') return 'local'
  if (raw === 'hosted') return 'hosted'
  throw Object.assign(new Error(`不支持的部署模式配置：${raw}（仅支持 local 或 hosted）`), { status: 500 })
}

export function defaultLocalScope() {
  return {
    tenantId: 'local',
    userId: 'owner',
    role: 'owner',
    mode: 'local',
    storageKey: '',
  }
}

export function resolveRequestScope(req, peer, config = {}) {
  const mode = deploymentMode(config)
  if (mode !== 'hosted') {
    return defaultLocalScope()
  }
  const headers = req?.headers || {}
  const tenantRaw = String(peer?.principal?.tenantId || headers['x-agentos-tenant-id'] || headers['x-tenant-id'] || 'default').trim()
  const userRaw = String(peer?.principal?.userId || peer?.principal?.id || headers['x-agentos-user-id'] || headers['x-user-id'] || '').trim()
  const roleRaw = peer?.principal?.role || headers['x-agentos-role'] || 'member'
  if (!userRaw) {
    throw Object.assign(new Error('托管模式下缺少用户身份标识。'), { status: 401 })
  }
  const tenantId = tenantRaw || 'default'
  const userId = userRaw
  return {
    tenantId,
    userId,
    role: cleanRole(roleRaw),
    mode: 'hosted',
    storageKey: `${encodeStorageSegment(tenantId, 'default')}/${encodeStorageSegment(userId, 'anonymous')}`,
  }
}

export function resolveToolScope(exec, config = {}) {
  const mode = deploymentMode(config)
  if (mode !== 'hosted') {
    return defaultLocalScope()
  }
  const p = exec?.principal || exec?.scope || exec?.session?.principal || null
  const userRaw = String(p?.userId || p?.id || '').trim()
  if (!userRaw) {
    throw Object.assign(new Error('托管模式下对话工具缺少可信用户身份，已拒绝访问。'), { status: 401 })
  }
  const tenantId = String(p?.tenantId || 'default').trim() || 'default'
  return {
    tenantId,
    userId: userRaw,
    role: cleanRole(p?.role || 'member'),
    mode: 'hosted',
    storageKey: `${encodeStorageSegment(tenantId, 'default')}/${encodeStorageSegment(userRaw, 'anonymous')}`,
  }
}

export function scopeStorageKey(scope) {
  if (!scope || scope.mode !== 'hosted') return ''
  if (typeof scope.storageKey === 'string' && scope.storageKey) return scope.storageKey
  return `${encodeStorageSegment(scope.tenantId || 'default', 'default')}/${encodeStorageSegment(scope.userId || 'anonymous', 'anonymous')}`
}

export function clientStorageScopeKey(scope) {
  if (!scope || scope.mode !== 'hosted') return 'local'
  return scopeStorageKey(scope).replace('/', '__')
}

export function isLocalPathAllowed(scope, config = {}) {
  if (config.allowLocalPaths === false) return false
  return !scope || scope.mode !== 'hosted'
}

export function assertTaskOwnership(taskScope, requestScope) {
  if (!requestScope || requestScope.mode !== 'hosted') return
  if (requestScope.role === 'admin') return
  if (!taskScope || taskScope.tenantId !== requestScope.tenantId || taskScope.userId !== requestScope.userId) {
    throw Object.assign(new Error('无权访问该蓝图任务。'), { status: 403 })
  }
}
