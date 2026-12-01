/**
 * The passkey hint's showings. Each passkey prompt the line sits beside counts one showing, all but
 * the one already up when the line appeared, and the line goes once its showings are spent.
 */
import {
  bestEffort,
  memoryStore,
  type ProvingProgress,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"

/** Signature attempts the line accompanies before it stops by itself. */
export const HINT_SHOWINGS = 3

export interface PasskeyHintInputs {
  /** The page's prover progress: each `signing.started` is one prompt. */
  progress: ReadonlyStore<Pick<ProvingProgress, "signing">>
  /** Counts one showing, and resolves with the count before it. */
  countShowing: () => Promise<number>
  /** Saves that the line never shows again. */
  saveDismissed: () => void
}

/** `shown`: whether the line shows when the working beat appears. */
export function openPasskeyHintFlow(shown: boolean, latest: () => PasskeyHintInputs) {
  const show = memoryStore(shown)
  return {
    show: show.readonly,
    /** "Don't show again": the line goes, here and on every later working beat. */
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
