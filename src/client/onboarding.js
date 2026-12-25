const PREFIX = 'hb_onboarding_v1'

export function onboardingStorageKey(scopeKey = 'local') {
  const clean = String(scopeKey || 'local').trim() || 'local'
  return `${PREFIX}:${clean}`
}

function resolveStorage(storage) {
  if (storage) return storage
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function hasSeenOnboarding(storage, scopeKey = 'local') {
  const s = resolveStorage(storage)
  if (!s) return true
  try {
    return s.getItem(onboardingStorageKey(scopeKey)) === '1'
  } catch {
    return true
  }
}

export function markOnboardingSeen(storage, scopeKey = 'local') {
  const s = resolveStorage(storage)
  if (!s) return false
  try {
    s.setItem(onboardingStorageKey(scopeKey), '1')
    return true
  } catch {
    return false
  }
}

export function resetOnboardingSeen(storage, scopeKey = 'local') {
  const s = resolveStorage(storage)
  if (!s) return false
  try {
    s.removeItem(onboardingStorageKey(scopeKey))
    return true
  } catch {
    return false
  }
}
