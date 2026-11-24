// Where the account's payment stands, which the app draws while the page pays and after its sheet
// has closed (docs/mobile/README.md, "Paying and requesting").
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { BusyWork, EngineFailure, EnginePayment, PaymentRunningStep } from "../protocol"

/**
 * How a transaction the node took ended, as front-core's receipt pass ended its operation: in a
 * block, or `dropped`, which the pass also calls one that reverted in its block and changed nothing.
 */
export type Inclusion = "mined" | "dropped"

/** What the page learns about a payment, in the order it runs. */
export type PaymentEvent =
  | { kind: "begin"; work: BusyWork; amount: string; tag?: string }
  /** The page posted the transaction's hash for the passkey to sign. */
  | { kind: "asked" }
  /** The passkey's signature checked out. */
  | { kind: "signed" }
  /** The app's native prover returned the proof. */
  | { kind: "proved" }
  /** The node has the transaction. */
  | { kind: "sent"; txHash: string }
  /** The sdk holds the payment for the last send's block, or stops holding it. */
  | { kind: "lastSend"; waiting: boolean }
  /** How `txHash` ended. */
  | { kind: "included"; txHash: string; inclusion: Inclusion }
  | { kind: "failed"; failure: EngineFailure }
  /**
   * The person closed the passkey sheet. Before a proof, the payment never ran; once it proves, a
   * further signature it asked for was refused, and it failed.
   */
  | { kind: "aborted"; failure: EngineFailure }

const RUNNING: readonly string[] = ["preparing", "passkey", "proving", "sending"]

/** The step each boundary leaves, and the step it enters. */
const BOUNDARY = {
  asked: ["preparing", "passkey"],
  signed: ["passkey", "proving"],
  proved: ["proving", "sending"],
} as const

const DROPPED: EngineFailure = {
  code: "tx.failed",
  detail: "the node dropped the transaction, or it reverted in its block",
}

/** The payment runs, or waits for its block: the page takes no other payment meanwhile. */
export const paying = (payment: EnginePayment | undefined): boolean =>
  !!payment && (RUNNING.includes(payment.step) || payment.step === "sent")

/** What the payment is, apart from where it stands. */
const about = ({ kind, amount, tag }: EnginePayment) => ({ kind, amount, ...(tag && { tag }) })

/**
 * The payment after `event` at `at`. It returns `current` itself when the event does not apply: a
 * boundary heard outside its step, such as a proof the page made for no payment, a block for
 * another transaction, or a second payment while one runs.
 */
export function paymentTransition(
  current: EnginePayment | undefined,
  event: PaymentEvent,
  at: number,
): EnginePayment | undefined {
  const running = current && RUNNING.includes(current.step) ? current : undefined
  switch (event.kind) {
    case "begin": {
      if (paying(current)) return current
      const { work, amount, tag } = event
      return { kind: work, amount, ...(tag && { tag }), step: "preparing", since: at }
    }
    case "asked":
    case "signed":
    case "proved": {
      const [from, to] = BOUNDARY[event.kind]
      return current?.step === from ? { ...about(current), step: to, since: at } : current
    }
    case "lastSend": {
      if (current?.step !== "preparing" || !!current.waitsForLast === event.waiting) return current
      return {
        ...about(current),
        step: "preparing",
        since: at,
        ...(event.waiting && { waitsForLast: true as const }),
      }
    }
    case "sent":
      return running
        ? { ...about(running), step: "sent", since: at, txHash: event.txHash }
        : current
    case "included": {
      if (current?.step !== "sent" || current.txHash !== event.txHash) return current
      const { txHash } = current
      return event.inclusion === "dropped"
        ? { ...about(current), step: "failed", since: at, during: "sent", failure: DROPPED, txHash }
        : { ...about(current), step: "settled", since: at, txHash, inBlock: true }
    }
    case "aborted":
    case "failed": {
      if (!running) return current
      if (event.kind === "aborted" && (running.step === "preparing" || running.step === "passkey"))
        return undefined
      return {
        ...about(running),
        step: "failed",
        since: at,
        during: running.step as PaymentRunningStep,
        failure: event.failure,
      }
    }
  }
}

export interface PaymentStage {
  /** The account's payment, or the last it ran. Absent until the first payment. */
  payment: ReadonlyStore<EnginePayment | undefined>
  /** Moves the payment on, through `paymentTransition` alone. */
  hear(event: PaymentEvent): void
}

/** The page's payment, timed by `now`. */
export function createPaymentStage(now: () => number): PaymentStage {
  const payment = memoryStore<EnginePayment | undefined>(undefined)
  return {
    payment: payment.readonly,
    hear(event) {
      const current = payment.get()
      const next = paymentTransition(current, event, now())
      if (next !== current) payment.set(next)
    },
  }
}
