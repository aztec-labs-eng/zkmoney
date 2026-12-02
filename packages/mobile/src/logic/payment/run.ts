import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import type { PayOutcome } from "../pay/pay.ts"
import { linkConfirmation, paymentSince, shownLink, type EnginePayment } from "./payment.ts"

/** What a pay sheet asked the page for, and what came of it. */
export interface PayRun {
  /** Counts the sheet's asks and fresh starts, so a reply to an earlier ask changes nothing. */
  turn: number
  /** When the sheet asked the page for the payment. */
  askedAt?: number
  /** The page replied, so the sheet waits no longer: it follows the payment, or shows the form. */
  replied: boolean
  failure?: EngineFailure
  outcome?: PayOutcome
  /** The link the ask showed, kept should iOS end the page, which empties its Stores. */
  shown?: string
  /** The amount and note of the last ask, which the form shows again. */
  form?: PayForm
}

export interface PayForm {
  amount: string
  note: string
}

export interface PayRunStore {
  get(): PayRun
  subscribe(listener: () => void): () => void
  /** The sheet asks the page for the payment `form` holds now. Returns the ask, for its reply. */
  ask(form: PayForm): number
  /** The page's reply to `ask`, unless the sheet asked again or started over since. */
  reply(ask: number, after: { outcome?: PayOutcome; failure?: EngineFailure }): void
  /** The page named the paylink's link. */
  show(url: string): void
  /** The form again, with its amount and note and nothing asked. */
  restart(): void
}

/**
 * A pay sheet's run: what it asked the page for, and the page's reply. Root keeps it for as long as
 * that sheet is open, so a sheet that mounts again picks up the payment it asked for, and a reply that
 * came while it was away, rather than offer its form again.
 */
export function payRun(now: () => number = Date.now): PayRunStore {
  let run: PayRun = { turn: 0, replied: false }
  const listeners = new Set<() => void>()
  const set = (next: PayRun) => {
    run = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => run,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    ask(form) {
      set({ turn: run.turn + 1, askedAt: now(), replied: false, form })
      return run.turn
    },
    reply(ask, { outcome, failure }) {
      if (ask === run.turn) set({ ...run, replied: true, outcome, failure })
    },
    show(url) {
      if (run.shown !== url) set({ ...run, shown: url })
    },
    restart() {
      set({ turn: run.turn + 1, replied: false, form: run.form })
    },
  }
}

/**
 * Where a pay sheet stands on `run`, from the page's `payment`: the payment it asked for, whether
 * it still waits for the page's reply, and the link it shows.
 */
export function runState(run: PayRun, payment: EnginePayment | undefined) {
  const ours = run.askedAt === undefined ? undefined : paymentSince(payment, run.askedAt)
  // A send the page says went waits for Wallet to take it.
  const working = run.askedAt !== undefined && (!run.replied || run.outcome?.kind === "sent")
  // The page names a paylink's link before the passkey asks, and its reply comes once it is in a block.
  const link = run.outcome?.kind === "link" ? run.outcome.url : shownLink(ours) ?? run.shown
  return { ours, working, link, confirmation: linkConfirmation(ours) }
}
