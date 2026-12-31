import type {
  BusyWork,
  EngineContacts,
  EngineL1Wallet,
  PaymentRunningStep,
} from "@obsidion/mobile-engine/protocol"
import type { EngineClient, EngineStore } from "../engineClient/engineClient.ts"
import { fill } from "../fill/fill.ts"
import { copy } from "./payment.copy.ts"
import {
  beatWords,
  payeeOf,
  paymentFigure,
  reached,
  sheetBeat,
  type EnginePayment,
} from "./payment.ts"

/**
 * What iOS's Live Activity, on iOS 26 and later, and Android's notification say of a payment that
 * runs while the person is away from the app: the work, which for a send or a withdrawal names its
 * amount and payee as the payment notice does, a saved wallet by its name, and for a paylink its
 * amount, its step, and how many of its two steps, proving and sending, are done for the bar. Once
 * the page's work for it ended, its `outcome`: `sent` once the node has it, or `failed`.
 */
export interface LiveNotificationCopy {
  title: string
  subtitle: string
  /** The payment's kind, whose steps the app times (`workPace.ts`). */
  kind: BusyWork
  done: number
  total: number
  outcome?: "sent" | "failed"
  /** What they say once the app can no longer follow the payment while the person is away. */
  stalled: string
}

/**
 * The steps the bar counts while the person is away. Preparing and the passkey run with the app in
 * front, so they count as the start of proving (Niall, 2026-12-02).
 */
export const AWAY: readonly PaymentRunningStep[] = ["proving", "sending"]

/**
 * The payment as the phone says it outside the app: still sending until the page gives back the
 * background time it holds for it, once the node has the transaction. The Operation holds the
 * transaction's hash sooner, from just before the page uploads it.
 */
export function heldPayment(
  engine: Pick<EngineClient, "getState" | "subscribe" | "payment">,
): EngineStore<EnginePayment> {
  return {
    get() {
      const payment = engine.payment.get()
      const hashed = payment?.step === "sent" || (payment?.step === "settled" && !payment.inBlock)
      if (!hashed || !engine.getState()?.busy?.work.includes(payment.kind)) return payment
      return { ...payment, step: "sending" }
    },
    subscribe(listener) {
      const stops = [engine.payment.subscribe(listener), engine.subscribe(listener)]
      return () => stops.forEach((stop) => stop())
    },
  }
}

/**
 * The Live Activity's words for the payment, with its outcome once the node has it or it failed:
 * the page's work for it ends there. None without a payment. `l1Wallets` name the saved wallets.
 */
export function liveNotificationCopy(
  payment: EnginePayment | undefined,
  l1Wallets?: readonly EngineL1Wallet[],
): LiveNotificationCopy | undefined {
  if (!payment) return undefined
  const step = reached(payment)
  const sent = step === "sent" || step === "settled"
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
        : payment.kind === "moveSavings" && payment.move
        ? copy.liveNotification.move[payment.move]
        : copy.liveNotification.title[payment.kind],
    subtitle: beatWords(copy.beat, sheetBeat(payment), payment),
    kind: payment.kind,
    done: sent ? AWAY.length : Math.max(0, AWAY.indexOf(step as PaymentRunningStep)),
    total: AWAY.length,
    stalled: copy.liveNotification.stalled,
  }
  const outcome = payment.step === "failed" ? "failed" : sent ? "sent" : undefined
  return outcome ? endedCopy(words, outcome) : words
}

/** The copy once the payment ended: how, in place of its step, with the bar full once it was sent. */
export function endedCopy(
  words: LiveNotificationCopy,
  outcome: "sent" | "failed",
): LiveNotificationCopy {
  return {
    ...words,
    subtitle: copy.liveNotification.outcome[outcome],
    outcome,
    ...(outcome === "sent" && { done: words.total }),
  }
}

/**
 * Tells `name` what Android's notification says while the page's work that is no payment runs, each
 * time it changes, and null once none of that work has words. Returns the stop.
 */
export function followWorkTitle(
  engine: Pick<EngineClient, "getState" | "subscribe">,
  name: (title: string | null) => void,
): () => void {
  let told: string | null = null
  const update = () => {
    const announcing = engine.getState()?.busy?.work.includes("depositAddress")
    const title = announcing ? copy.announcing : null
    if (title === told) return
    told = title
    name(title)
  }
  const stop = engine.subscribe(update)
  update()
  return stop
}

/**
 * Tells `describe` the payment's Live Activity words each time they change, its outcome once it
 * ended, and null once the payment goes (internal-docs/mobile/README.md, "Leaving the app"). Nothing until a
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
