import type { ReadonlyStore, TabStash } from "@obsidion/front-core/headless"

/** Where a signup that started on another page goes back to once its account is activated. */
const AFTER_ACTIVATION_KEY = "obsidion.after-activation"

/** Keeps `path` for this tab until the account is activated. */
export function stashAfterActivation(stash: TabStash, path: string): void {
  stash.set(AFTER_ACTIVATION_KEY, path)
}

/** The path kept for after activation, removed as it is read. */
export function takeAfterActivation(stash: TabStash): string | null {
  const path = stash.get(AFTER_ACTIVATION_KEY)
  if (path !== null) stash.remove(AFTER_ACTIVATION_KEY)
  return path
}

export interface AfterActivationInputs {
  navigate: (to: string, options: { replace: true }) => void
}

/** Home's hand-back: once `activated` holds, it goes to the path kept for after activation. */
export function openAfterActivationFlow(
  deps: { activated: ReadonlyStore<boolean>; stash: TabStash },
  latest: () => AfterActivationInputs,
) {
  return {
    start(signal: AbortSignal) {
      const follow = () => {
        if (signal.aborted || !deps.activated.get()) return
        const path = takeAfterActivation(deps.stash)
        if (path !== null) latest().navigate(path, { replace: true })
      }
      const off = deps.activated.subscribe(follow)
      signal.addEventListener("abort", off, { once: true })
      follow()
    },
  }
}
