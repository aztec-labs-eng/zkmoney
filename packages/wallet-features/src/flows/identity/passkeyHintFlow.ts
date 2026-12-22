import {
  bestEffort,
  memoryStore,
  type ProvingProgress,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"

export const HINT_SHOWINGS = 3

export interface PasskeyHintInputs {
  progress: ReadonlyStore<Pick<ProvingProgress, "signing">>
  countShowing: () => Promise<number>
  saveDismissed: () => void
}

export function openPasskeyHintFlow(shown: boolean, latest: () => PasskeyHintInputs) {
  const show = memoryStore(shown)
  return {
    show: show.readonly,
    dismiss() {
      latest().saveDismissed()
      show.set(false)
    },
    start(signal: AbortSignal) {
      const { progress } = latest()
      let started = progress.get().signing.started
      const off = progress.subscribe(() => {
        const next = progress.get().signing.started
        if (!show.get() || next === started) return
        started = next
        void bestEffort("unknown", latest().countShowing()).then((count) => {
          if (count !== undefined && count >= HINT_SHOWINGS) show.set(false)
        })
      })
      signal.addEventListener("abort", off, { once: true })
    },
  }
}
