// Where the account's payment stands, which the app draws while the page pays and after its sheet
// has closed (docs/mobile/README.md, "Paying and requesting").
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { BusyWork, EngineFailure, EnginePayment, PaymentRunningStep } from "../protocol"

/** How a payment's Operation ended, or `unknown` once the page stopped waiting for it. */
export type Inclusion = "mined" | "failed" | "unknown"

/** How a payment's Operation ended: settled in a block, or failed. */
export type Ending = Exclude<Inclusion, "unknown">

/** What the page learns about a payment, in the order it runs. */
export type PaymentEvent =
  | { kind: "begin"; work: BusyWork; amount: string; tag?: string }
  /** A paylink's create named its link. It does so before the passkey asks. */
  | { kind: "linked"; url: string }
  /** The page posted the transaction's hash for the passkey to sign. */
  | { kind: "asked" }
  /** The passkey's signature checked out. */
  | { kind: "signed" }
  /** The app's native prover returned the proof. */
  | { kind: "proved" }
  /** The payment's Operation holds the transaction's hash. */
  | { kind: "sent"; txHash: string }
  /** The sdk holds the payment for the last send's block, or stops holding it. */
  | { kind: "lastSend"; waiting: boolean }
  /**
   * How `txHash` ended, or `unknown` once five minutes passed with no word. The page then goes
   * on watching it, and hears how it ended.
   */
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

/** Whether `payment` still holds the page: it runs, or waits for its block. */
export const paymentHolds = (payment: EnginePayment | undefined) =>
  !!payment && (RUNNING.includes(payment.step) || payment.step === "sent")

const FAILED: EngineFailure = { code: "tx.failed", detail: "the payment's Operation failed" }

/** What the payment is, apart from where it stands. */
const about = ({ kind, amount, tag, url }: EnginePayment) => ({
  kind,
  amount,
  ...(tag && { tag }),
  ...(url && { url }),
})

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
      if (paymentHolds(current)) return current
      const { work, amount, tag } = event
      return { kind: work, amount, ...(tag && { tag }), step: "preparing", since: at }
    }
    case "linked":
      return running?.kind === "createPaylink" ? { ...running, url: event.url } : current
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
      // Past five minutes with no word, the page goes on watching the transaction it gave up on.
      const watched =
        current?.step === "sent" ||
        (current?.step === "settled" && !current.inBlock && event.inclusion !== "unknown")
          ? current
          : undefined
      if (!watched || watched.txHash !== event.txHash) return current
      const { txHash } = watched
      const failure = event.inclusion === "failed" ? FAILED : undefined
      return failure
        ? { ...about(watched), step: "failed", since: at, during: "sent", failure, txHash }
        : {
            ...about(watched),
            step: "settled",
            since: at,
            txHash,
            inBlock: event.inclusion === "mined",
          }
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
