import { dependencies } from "../package.json"

// ponytail: hard-coded v5 freeze, 30 minutes before the v6 payload; delete it with the v5 wallet.
export const FREEZE_AT = Date.UTC(2026, 9, 26, 8)
// Short, so a tab that slept or sat in the background stops soon after it wakes.
const CHECK_MS = 15_000

/** `next` merges forward into the v6 wallet, which must not freeze. `vite dev` never freezes. */
export function freezesBuild(deps: Record<string, string | undefined>, dev: boolean): boolean {
  return !dev && !!deps["@aztec/aztec.js"]?.startsWith("v5")
}

export const FREEZES = freezesBuild(dependencies, import.meta.env.DEV)

export function isFrozen(now = Date.now()): boolean {
  return now >= FREEZE_AT
}

/**
 * Reloads an open tab once the freeze starts, so nothing it runs in memory outlives it. The
 * reloaded page boots into the freeze screen. Polls the clock instead of one long timer, which
 * would fire late after sleep.
 */
export function reloadAtFreeze(
  // Lazy, so the boot chunk does not take the wallet store.
  reload = () => void import("./platform/storage/walletStorage").then((m) => m.reloadPage()),
  now = () => Date.now(),
): () => void {
  const timer = setInterval(() => {
    if (!isFrozen(now())) return
    clearInterval(timer)
    reload()
  }, CHECK_MS)
  return () => clearInterval(timer)
}

/** Replaces the page with the maintenance page. Its refresh loads whatever is published next. */
export async function showFreezePage(): Promise<void> {
  const { default: html } = await import("../maintenance/maintenance.html?raw")
  document.open()
  document.write(html)
  document.close()
}
