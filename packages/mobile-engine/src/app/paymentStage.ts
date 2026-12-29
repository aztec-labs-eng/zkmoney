// The payment the page runs, as far as only the page knows it: the app joins it with the account's
// Operations (internal-docs/mobile/README.md, "Paying and requesting").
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
      requestId?: string
      requesterPin?: string
      address?: string
      chainId?: number
      gas?: string
      move?: "in" | "out"
      vault?: string
      /** When a prepared send began, before its request: its Operation began then. */
      startedAt?: number
    }
  /** The page posted the transaction's hash for the passkey, or the phone key, to sign. */
  | { kind: "asked"; phoneKey?: true }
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
    const {
      work,
      flow,
      amount,
      tag,
      requestId,
      requesterPin,
      address,
      chainId,
      gas,
      move,
      vault,
      startedAt = at,
    } = event
    return {
      kind: work,
      flow,
      amount,
      ...(tag && { tag }),
      ...(requestId && { requestId }),
      ...(requesterPin && { requesterPin }),
      ...(address && { address }),
      ...(chainId !== undefined && { chainId }),
      ...(gas && { gas }),
      ...(move && { move }),
      ...(vault && { vault }),
      startedAt,
      step: "preparing",
      since: at,
    }
  }
  if (!current || current.failure) return current
  const { waitsForLast: _, ...about } = current
  switch (event.kind) {
    case "asked":
      // The phone key can't approve now, and the passkey asks in the same step.
      if (current.step === "passkey" && current.phoneKey && !event.phoneKey) {
        const { phoneKey: _phoneKey, ...asked } = about
        return asked
      }
      if (current.step !== "preparing") return current
      return { ...about, step: "passkey", since: at, ...(event.phoneKey && { phoneKey: true }) }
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
  /** Set from a payment's request until the node has its transaction, or until the payment ends. */
  sending: Store<boolean>
  /** The hash of the last transaction the node took from this page, a payment's or any other. */
  taken: Store<string | undefined>
  /**
   * A payment is sending and waits for no earlier send. The Session's background tasks hold
   * meanwhile, so the payment's calls into the PXE, from its setup to its proof, queue behind none
   * of theirs, and its upload shares the connection with none. The wait for an earlier send can last
   * minutes and needs no PXE, so the tasks run.
   */
  holdsTasks: ReadonlyStore<boolean>
}

/** The page's payment, timed by `now`. */
export function createPaymentStage(now: () => number): PaymentStage {
  const run = memoryStore<PaymentRun | undefined>(undefined)
  const sending = memoryStore(false)
  return {
    run: run.readonly,
    sending,
    taken: memoryStore<string | undefined>(undefined),
    holdsTasks: derived(
      [sending.readonly, run.readonly],
      (on, current) => on && !current?.waitsForLast,
    ),
    hear(event) {
      const current = run.get()
      const next = paymentTransition(current, event, now())
      if (next !== current) run.set(next)
    },
  }
}
