// RMP: state that survives a remount of the page.
//
// TREK swaps its whole route tree when the phone-shell media query flips (see
// mobile/useIsPhone.ts). Print preview lays the page out at paper width, which can flip
// it, so the printout remounted mid-print and printed "Loading…". Pages keep what they
// loaded (and what was typed) here, so a remount renders the finished page at once; the
// data is still refreshed in the background.
import { useCallback, useState } from 'react'

const memo = new Map<string, unknown>()

export function useMemoState<T>(key: string, init: T): [T, (u: T | ((prev: T) => T)) => void] {
  const [state, setState] = useState<{ key: string; v: T }>(() => ({ key, v: memo.has(key) ? memo.get(key) as T : init }))
  const v = state.key === key ? state.v : (memo.has(key) ? memo.get(key) as T : init)
  const set = useCallback((u: T | ((prev: T) => T)) => {
    setState(prev => {
      const base = prev.key === key ? prev.v : (memo.has(key) ? memo.get(key) as T : init)
      const next = typeof u === 'function' ? (u as (p: T) => T)(base) : u
      memo.set(key, next)
      return { key, v: next }
    })
    // init is a constant per call site
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return [v, set]
}

/** Peek without subscribing (for effects that skip work already done). */
export function memoGet<T>(key: string): T | undefined {
  return memo.get(key) as T | undefined
}
