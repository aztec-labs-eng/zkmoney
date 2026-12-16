import { useState } from "react"
import { errorMessage } from "../../errors/catalog"

/** A card command's own state: whether it runs, and the words of how it failed. */
export interface CardAction {
  busy: boolean
  error: string | undefined
  /** Runs `work` once at a time; a failure becomes words and does not throw. */
  run(work: () => Promise<unknown>): Promise<boolean>
  clear(): void
}

export function useCardAction(): CardAction {
  const [state, setState] = useState<{ busy: boolean; error: string | undefined }>({
    busy: false,
    error: undefined,
  })
  return {
    ...state,
    clear: () => setState({ busy: false, error: undefined }),
    async run(work) {
      if (state.busy) return false
      setState({ busy: true, error: undefined })
      try {
        await work()
        setState({ busy: false, error: undefined })
        return true
      } catch (e) {
        setState({ busy: false, error: errorMessage(e) })
        return false
      }
    },
  }
}
