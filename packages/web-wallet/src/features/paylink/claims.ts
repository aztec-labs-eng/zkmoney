import { memoryStore } from "@obsidion/front-core"

/** Home's check of whether a stashed link pays the open registration, for the hero to show. */
export interface LinkFunding {
  fragment: string
  state: "checking" | "review"
  amount?: bigint
}

/** The page's claims, by link fragment. */
export interface ClaimsState {
  /** Links with a claim in flight, from any surface: Home offers no prompt for one. */
  running: ReadonlySet<string>
  /**
   * Links whose claim failed on this page, with why when there is something to say. Home's own
   * claim of such a link runs no more: its review, with its Claim, is the retry.
   */
  failed: ReadonlyMap<string, string | undefined>
  /**
   * A request to open Home's claim flow on one stashed link, raised by the activation surfaces for
   * a ticket-funded registration whose bound link is on this tab, so the review that claims it
   * opens in the one place that owns the claim.
   */
  requested: string | null
  funding: LinkFunding | null
}

/**
 * The page's claim state: page state, so a claim outlives the screen and the session hand-off
 * that started it.
 */
export function createClaims() {
  const state = memoryStore<ClaimsState>({
    running: new Set(),
    failed: new Map(),
    requested: null,
    funding: null,
  })
  const set = (patch: Partial<ClaimsState>) => state.set({ ...state.get(), ...patch })
  return {
    state: state.readonly,
    start(fragment: string) {
      const failed = new Map(state.get().failed)
      failed.delete(fragment)
      set({ running: new Set(state.get().running).add(fragment), failed })
    },
    end(fragment: string) {
      const running = new Set(state.get().running)
      running.delete(fragment)
      set({ running })
    },
    failed(fragment: string, reason: string | undefined) {
      set({ failed: new Map(state.get().failed).set(fragment, reason) })
    },
    /** Opens Home's review of `fragment`; null once it closes. */
    request(fragment: string | null) {
      if (state.get().requested !== fragment) set({ requested: fragment })
    },
    fund(next: LinkFunding | null) {
      const { funding } = state.get()
      if (
        funding?.fragment === next?.fragment &&
        funding?.state === next?.state &&
        funding?.amount === next?.amount
      )
        return
      set({ funding: next })
    },
  }
}

export type Claims = ReturnType<typeof createClaims>
