import type {
  EngineContacts,
  EngineL1Wallet,
  PaymentRunningStep,
} from "@obsidion/mobile-engine/protocol"
import type { EngineStore } from "../engineClient/engineClient.ts"
import { fill } from "../fill/fill.ts"
import { copy } from "./payment.copy.ts"
import { payeeOf, paymentFigure, reached, sheetBeat, type EnginePayment } from "./payment.ts"

/**
 * What iOS's Live Activity, on iOS 26 and later, and Android's notification say of a payment that
 * runs while the person is away from the app: the work, which for a send or a withdrawal names its
 * amount and payee as Wallet's card does, a saved wallet by its name, and for a paylink its amount,
 * its step, and how many of its steps are done for the bar. Once the page's work for it ended, its
 * `outcome`: `sent` once the node has it, or `failed`.
 */
export interface LiveNotificationCopy {
  title: string
  subtitle: string
  done: number
  total: number
  outcome?: "sent" | "failed"
  /** What they say once the app can no longer follow the payment while the person is away. */
  stalled: string
}

/** The steps a payment runs through, in order, until the node has it. */
const RUNNING: readonly PaymentRunningStep[] = ["preparing", "passkey", "proving", "sending"]

/**
 * The Live Activity's words for the payment, with its outcome once the node has it or it failed:
 * the page's work for it ends there. None without a payment. `l1Wallets` name the saved wallets.
 */
export function liveNotificationCopy(
  payment: EnginePayment | undefined,
  l1Wallets?: readonly EngineL1Wallet[],
): LiveNotificationCopy | undefined {
  if (!payment) return undefined
  const running = RUNNING.indexOf(reached(payment) as PaymentRunningStep)
  const payee = payeeOf(payment, l1Wallets)
  const amount = paymentFigure(payment.amount)
  const words: LiveNotificationCopy = {
    title:
      payment.kind === "send" && payee
        ? fill(copy.sending, { amount, tag: payee })
        : payment.kind === "withdraw" && payee
        ? fill(copy.withdrawing, { amount, address: payee })
        : payment.kind === "createPaylink"
        ? fill(copy.creating, { amount })
        : copy.liveNotification.title[payment.kind],
    subtitle: copy.beat[sheetBeat(payment)],
    done: running < 0 ? RUNNING.length : running,
    total: RUNNING.length,
    stalled: copy.liveNotification.stalled,
  }
  const outcome = payment.step === "failed" ? "failed" : running < 0 ? "sent" : undefined
  return outcome ? { ...words, subtitle: copy.liveNotification.outcome[outcome], outcome } : words
}

/**
 * Tells `describe` the payment's Live Activity words each time they change, its outcome once it
 * ended, and null once the payment goes (docs/mobile/README.md, "Leaving the app"). Nothing until a
 * payment runs. `contacts` names a withdrawal's saved wallet. Returns the stop.
 */
export function followLiveNotificationCopy(
  payment: EngineStore<EnginePayment>,
  contacts: EngineStore<EngineContacts>,
  describe: (words: LiveNotificationCopy | null) => void,
): () => void {
  let told = "null"
  const update = () => {
    const words = liveNotificationCopy(payment.get(), contacts.get()?.l1Wallets) ?? null
    const text = JSON.stringify(words)
    if (text === told) return
    told = text
    describe(words)
  }
  const stops = [payment.subscribe(update), contacts.subscribe(update)]
  update()
  return () => stops.forEach((stop) => stop())
}
