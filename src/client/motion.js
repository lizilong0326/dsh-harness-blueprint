import { useLayoutEffect, useSyncExternalStore } from 'react'
import { createScope } from 'animejs'

const preference = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')
const read = () => Boolean(preference?.matches)
const observe = listener => {
  preference?.addEventListener?.('change', listener)
  return () => preference?.removeEventListener?.('change', listener)
}

export function useReducedMotion() {
  return useSyncExternalStore(observe, read, () => true)
}

// DSH shares a document with the other panels. Never address a selector
// outside the mounted root, and restore inline styles on every teardown.
export function useMotionEffect(ref, setup, deps) {
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || reduced) return
    const scope = createScope({ root: node })
    try {
      scope.add(self => setup(self, node))
    } catch (error) {
      scope.revert()
      console.warn('蓝图动效已回退到静态视图', error)
      return
    }
    return () => scope.revert()
  }, [reduced, ...deps])
}
