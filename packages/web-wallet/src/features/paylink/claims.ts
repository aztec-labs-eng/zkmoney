import { memoryStore } from "@obsidion/front-core"
import { peekClaimStash } from "./claimStash"
import { ticketSignupCommitted } from "./ticketContinuation"

/**
 * What Home's automatic claim of a ticket link waits for before it starts: the claim window, with
 * its countdown, or the wallet and the link to be read. Nothing runs yet, so the bell has no row,
 * and the activation surfaces say this instead of claiming.
 */
export type AutoClaimHold = { countdown: string } | "preparing"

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
   * Links whose automatic claim on Home is over without a claim: it failed past its retries, or it
   * cannot run (an email link's sign-in needs the tap, or the claim window could not be read).
   * Until then the activation surfaces report the claim as under way.
   */
  gaveUp: ReadonlySet<string>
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
  typeof hold === "object" ? hold.countdown : hold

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
    hold(fragment: string, hold: AutoClaimHold | undefined) {
      const { holds } = state.get()
      if (holdLabel(holds.get(fragment)) === holdLabel(hold)) return
      set({ holds: hold ? new Map(holds).set(fragment, hold) : without(holds, fragment) })
    },
    request(fragment: string) {
      set({ requested: fragment })
    },
    /** Home takes the request; a second render sees nothing pending. */
    take(): string | null {
      const { requested } = state.get()
      if (requested !== null) set({ requested: null })
      return requested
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

/**
 * The review of the link that pays for this account's name, with the claim's step and status:
 * what the bell's row and the hero open. False when the bound link is not on this tab.
 */
export function openTicketClaimReview(claims: Pick<Claims, "request">): boolean {
  const stash = peekClaimStash()
  if (!stash || !ticketSignupCommitted(stash)) return false
  claims.request(stash)
  return true
}
