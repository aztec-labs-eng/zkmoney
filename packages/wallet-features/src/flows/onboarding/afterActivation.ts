import type { ReadonlyStore, TabStash } from "@obsidion/front-core/headless"

const AFTER_ACTIVATION_KEY = "obsidion.after-activation"

export function stashAfterActivation(stash: TabStash, path: string): void {
  stash.set(AFTER_ACTIVATION_KEY, path)
}

export function takeAfterActivation(stash: TabStash): string | null {
  const path = stash.get(AFTER_ACTIVATION_KEY)
  if (path !== null) stash.remove(AFTER_ACTIVATION_KEY)
  return path
}

export interface AfterActivationInputs {
  navigate: (to: string, options: { replace: true }) => void
}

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
