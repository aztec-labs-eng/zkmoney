import { memoryStore } from "@obsidion/front-core"

/**
 * What Home's automatic claim of a ticket link waits for before it starts: the claim window to
 * open, or the wallet and the link to be read. Nothing runs yet, so the bell has no row, and the
 * activation surfaces say this instead of claiming.
 */
export type AutoClaimHold = { claimableFrom: number } | "preparing"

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
  /** Why a link's last claim failed, until it is claimed again: its review says so. */
  failures: ReadonlyMap<string, string>
  /**
   * Links whose automatic claim on Home is over without a claim: it failed, or it
   * cannot run (an email link's sign-in needs the tap, or the claim window could not be read).
   * Until then the activation surfaces report the claim as under way.
   */
  gaveUp: ReadonlySet<string>
  /** Links Home's automatic claim started on this page: their review opens on Home from then on. */
  autoTried: ReadonlySet<string>
  /** Links whose automatic claim ended on this page without a claim: it runs no more. */
  autoEnded: ReadonlySet<string>
  holds: ReadonlyMap<string, AutoClaimHold>
  /**
   * A request to open Home's claim flow on one stashed link, raised by the activation surfaces for
   * a ticket-funded registration whose bound link is on this tab, so the review that claims it
   * opens in the one place that owns the claim.
   */
  requested: string | null
  funding: LinkFunding | null
}

const holdLabel = (hold: AutoClaimHold | undefined) =>
  typeof hold === "object" ? hold.claimableFrom : hold

function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  const next = new Map(map)
  next.delete(key)
  return next
}

/**
 * The page's claim state: page state, so a claim outlives the screen and the session hand-off
 * that started it.
 */
export function createClaims() {
  const state = memoryStore<ClaimsState>({
    running: new Set(),
    failures: new Map(),
    gaveUp: new Set(),
    autoTried: new Set(),
    autoEnded: new Set(),
    holds: new Map(),
    requested: null,
    funding: null,
  })
  const set = (patch: Partial<ClaimsState>) => state.set({ ...state.get(), ...patch })
  return {
    state: state.readonly,
    start(fragment: string) {
      const { running, failures } = state.get()
      set({ running: new Set(running).add(fragment), failures: without(failures, fragment) })
    },
    startAuto(fragment: string) {
      const { running, failures, autoTried } = state.get()
      set({
        running: new Set(running).add(fragment),
        failures: without(failures, fragment),
        autoTried: new Set(autoTried).add(fragment),
      })
    },
    end(fragment: string) {
      const running = new Set(state.get().running)
      running.delete(fragment)
      set({ running })
    },
    failed(fragment: string, reason: string) {
      set({ failures: new Map(state.get().failures).set(fragment, reason) })
    },
    gaveUp(fragment: string) {
      const { gaveUp } = state.get()
      if (!gaveUp.has(fragment)) set({ gaveUp: new Set(gaveUp).add(fragment) })
    },
    endAuto(fragment: string) {
      const { gaveUp, autoEnded } = state.get()
      set({ gaveUp: new Set(gaveUp).add(fragment), autoEnded: new Set(autoEnded).add(fragment) })
    },
    hold(fragment: string, hold: AutoClaimHold | undefined) {
      const { holds } = state.get()
      if (holdLabel(holds.get(fragment)) === holdLabel(hold)) return
      set({ holds: hold ? new Map(holds).set(fragment, hold) : without(holds, fragment) })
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
