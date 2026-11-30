// The payment the page runs, as far as only the page knows it: the app joins it with the account's
// Operations (docs/mobile/README.md, "Paying and requesting").
import { derived, memoryStore, type ReadonlyStore, type Store } from "@obsidion/front-core/headless"
import type { BusyWork, EngineFailure, PaymentRun } from "../protocol"

/** What the page learns about a payment, in the order it runs. */
export type PaymentEvent =
  | {
      kind: "begin"
      work: BusyWork
      flow: string
      amount: string
      tag?: string
      address?: string
    }
  /** The page posted the transaction's hash for the passkey to sign. */
  | { kind: "asked" }
  /** The passkey's signature checked out. */
  | { kind: "signed" }
  /** The app's native prover returned the proof. */
  | { kind: "proved" }
  /** The sdk holds the payment for the last send's block, or stops holding it. */
  | { kind: "lastSend"; waiting: boolean }
  /** A paylink's create named its link. */
  | { kind: "link"; url: string }
  | { kind: "failed"; failure: EngineFailure }
  /**
   * The person closed the passkey sheet. Before a proof, the payment never ran; once it proves, a
   * further signature it asked for was refused, and it failed.
   */
  | { kind: "aborted"; failure: EngineFailure }
  /** An earlier page's payment, rebuilt from its Operation once the account opened again. */
  | { kind: "restored"; run: PaymentRun }

/** The step each boundary leaves, and the step it enters. */
const BOUNDARY = {
  asked: ["preparing", "passkey"],
  signed: ["passkey", "proving"],
  proved: ["proving", "sending"],
} as const

/**
 * The payment after `event` at `at`. It returns `current` itself when the event does not apply: a
 * boundary heard outside its step, such as a proof the page made for no payment, any event once
 * the payment failed, or a restored payment once this page has one of its own. The page begins a
 * payment only once the last has ended.
 */
export function paymentTransition(
  current: PaymentRun | undefined,
  event: PaymentEvent,
  at: number,
): PaymentRun | undefined {
  if (event.kind === "restored") return current ?? event.run
  if (event.kind === "begin") {
    const { work, flow, amount, tag, address } = event
    return {
      kind: work,
      flow,
      amount,
      ...(tag && { tag }),
      ...(address && { address }),
      startedAt: at,
      step: "preparing",
      since: at,
    }
  }
  if (!current || current.failure) return current
  const { waitsForLast: _, ...about } = current
  switch (event.kind) {
    case "asked":
    case "signed":
    case "proved": {
      const [from, to] = BOUNDARY[event.kind]
      return current.step === from ? { ...about, step: to, since: at } : current
    }
    case "lastSend":
      if (current.step !== "preparing" || !!current.waitsForLast === event.waiting) return current
      return { ...about, since: at, ...(event.waiting && { waitsForLast: true as const }) }
    case "link":
      return { ...current, url: event.url }
    case "aborted":
      if (current.step === "preparing" || current.step === "passkey") return undefined
      return { ...about, failure: event.failure }
    case "failed":
      return { ...about, failure: event.failure }
  }
}

export interface PaymentStage {
  /** The payment the page runs, or ran last. Absent until the first payment. */
  run: ReadonlyStore<PaymentRun | undefined>
  /** Moves the payment on, through `paymentTransition` alone. */
  hear(event: PaymentEvent): void
  /** A payment of this page runs, from its request until its flow ends. */
  paying: Store<boolean>
  /**
   * A payment runs and has yet to ask for its passkey, and waits for no earlier send. The Session's
   * background tasks start no run meanwhile, so the payment's calls into the PXE queue behind none
   * of theirs. A payment that asks no passkey, such as a paylink's claim, holds them until it ends.
   */
  preparing: ReadonlyStore<boolean>
}

/** The page's payment, timed by `now`. */
export function createPaymentStage(now: () => number): PaymentStage {
  const run = memoryStore<PaymentRun | undefined>(undefined)
  const paying = memoryStore(false)
  return {
    run: run.readonly,
    paying,
    preparing: derived(
      [paying.readonly, run.readonly],
      (on, current) =>
        on && current?.step === "preparing" && !current.failure && !current.waitsForLast,
    ),
    hear(event) {
      const current = run.get()
      const next = paymentTransition(current, event, now())
      if (next !== current) run.set(next)
    },
  }
}
