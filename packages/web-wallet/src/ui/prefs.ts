import { useSyncExternalStore } from "react"

const HIDE_BALANCES_KEY = "webwallet.hide-balances"
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

export function loadHideBalances(): boolean {
  return localStorage.getItem(HIDE_BALANCES_KEY) === "true"
}

export function saveHideBalances(hidden: boolean): void {
  localStorage.setItem(HIDE_BALANCES_KEY, String(hidden))
  emit()
}

/** Hide-balances preference, shared live between Home and Settings. */
export function useHideBalances(): [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore((cb) => {
    listeners.add(cb)
    return () => listeners.delete(cb)
  }, loadHideBalances)
  return [hidden, saveHideBalances]
}
