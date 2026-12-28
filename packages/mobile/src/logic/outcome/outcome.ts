import type {
  ActivityItem,
  EngineActivity,
  EngineFailure,
  EngineSavingsLine,
  Unsent,
} from "@obsidion/mobile-engine/protocol"
import type { IconName } from "@obsidion/mobile-ds"
import { figure, moveFigure, sheetHead, signedFigure } from "../activity/activity.ts"
import { signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { decimalAmount, shownAmount } from "../pay/pay.ts"
import { listedItem, payeeOf, retryOf, type EnginePayment } from "../payment/payment.ts"
import { rowTime } from "../time/time.ts"
import { copy } from "./outcome.copy.ts"

/** A failed payment's outcome sheet, Paper's M1.4. */
export interface Outcome {
  icon: IconName
  title: string
  subtitle?: string
  /** Signed for the balance, and struck out: its money never moved. */
  amount: string
  /** Between the figure and the status: whom it was for, its message, or when it started. */
  facts: readonly (readonly [label: string, value: string])[]
  tile: { title: string; body: string }
}

/**
 * Where Try again takes a failed payment: the pay sheet to the same payee, the move sheet, or the
 * withdraw sheet of the investing asset `symbol` names, with the figure that was typed when it is
 * known.
 */
export type Retry =
  | NonNullable<ReturnType<typeof retryOf>>
  | { kind: "move"; direction: "in" | "out"; amount?: string; vault?: string }
  | { kind: "investWithdraw"; symbol: string; address: string; amount: string }

/** An outcome sheet: with its payment's failure while the page holds it, and where Try again goes. */
export interface ShownOutcome {
  outcome: Outcome
  failure?: EngineFailure
  retry?: Retry
}

/** The dollars of a shown figure, as the pay sheet and the move sheet open with them: `25.00`. */
const dollarsOf = (shown: string) => decimalAmount(shown.replace(/[$,]/g, ""))

/** A figure in cents, as a send's outcome shows one before Activity lists it: `$200.00`. */
const inCents = (shown: string) => {
  const dollars = dollarsOf(shown)
  return dollars ? shownAmount(dollars) : shown
}

/** A send's outcome, from its row or from the payment Wallet carries before Activity lists it. */
const sendOutcome = (send: {
  name: string
  amount: string
  unsent: Unsent
  when: string
  note?: string | undefined
}): Outcome => ({
  icon: "arrow-up-right",
  title: fill(copy.send.title, { name: send.name }),
  subtitle: send.when,
  amount: signed(send.amount, "out"),
  facts: [
    [copy.facts.to, send.name],
    ...(send.note ? [[copy.facts.message, send.note] as const] : []),
  ],
  tile: { title: copy.send.tile, body: fill(copy.send[send.unsent], { amount: send.amount }) },
})

/**
 * The outcome of a failed send, made paylink, withdrawal or move between the wallet and Savings
 * whose money never left. None for any other item: a claim's money may have been claimed since, and
 * a withdrawal that needs recovery left the wallet.
 */
export function itemOutcome(
  item: ActivityItem,
  vaults: readonly EngineSavingsLine[] | undefined,
  now: number,
): Outcome | undefined {
  const amount = inCents(figure(item))
  const when = rowTime(item.ts, now)
  // A figure that isn't whole dollars, such as `<$0.01`, keeps the row's own sign.
  const struck = amount === figure(item) ? signedFigure(item) : signed(amount, item.direction)
  const sheet = { amount: struck, subtitle: when }
  const where = (words: Record<Unsent, string>, unsent: Unsent) => fill(words[unsent], { amount })
  switch (item.kind) {
    case "transfer":
      return item.unsent
        ? sendOutcome({ name: item.title, amount, unsent: item.unsent, when, note: item.note })
        : undefined
    case "paylink":
      return item.unsent && item.created
        ? {
            ...sheet,
            icon: "link",
            title: copy.paylink.title,
            facts: item.note ? [[copy.facts.message, item.note]] : [],
            tile: { title: copy.paylink.tile, body: where(copy.paylink, item.unsent) },
          }
        : undefined
    case "withdrawal":
      return item.unsent
        ? {
            ...sheet,
            icon: "bank",
            title: copy.withdrawal.title,
            facts: [[copy.facts.to, item.title]],
            tile: {
              title: copy.withdrawal.tile,
              body: where(item.invest ? copy.investWithdrawal : copy.withdrawal, item.unsent),
            },
          }
        : undefined
    case "savingsMove": {
      if (item.state !== "failed" || item.move === "switch") return undefined
      // A move back names what left Savings once its vault is priced, as its tile does.
      const moved = moveFigure(item)
      return {
        icon: "chart-line-up",
        title: copy.move.title[item.move],
        subtitle: sheetHead(item, vaults).subtitle,
        amount: signed(moved, item.direction),
        facts: [[copy.facts.started, when]],
        tile: { title: copy.move.tile, body: fill(copy.move.failed[item.move], { amount: moved }) },
      }
    }
    default:
      return undefined
  }
}

/**
 * The outcome of a failed send Wallet carries before Activity lists it, which its row there opens.
 * A failed send's money never left, as the payment notice says.
 */
export function paymentOutcome(payment: EnginePayment, now: number): Outcome | undefined {
  if (payment.step !== "failed" || payment.kind !== "send") return undefined
  return sendOutcome({
    name: payeeOf(payment) ?? "",
    amount: shownAmount(payment.amount),
    unsent: payment.failure.code === "tx.interrupted" ? "closed" : "failed",
    when: rowTime(payment.since, now),
  })
}

/**
 * What an outcome sheet shows: an Activity item's, or for `"payment"` the failed send Wallet carries,
 * which becomes its row's once Activity lists it. None for an item with no outcome, whose detail
 * sheet shows instead, and none once the payment is no longer the failed one.
 */
export function shownOutcome(
  opened: ActivityItem | "payment",
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  vaults: readonly EngineSavingsLine[] | undefined,
  now: number,
): ShownOutcome | undefined {
  const listed = payment && listedItem(payment, activity)
  const item = opened === "payment" ? listed : opened
  // Report sends the failure only while the page holds it: the payment the item is the row of.
  const own = payment?.step === "failed" && (!item || item.id === listed?.id) ? payment : undefined
  const outcome = item ? itemOutcome(item, vaults, now) : own && paymentOutcome(own, now)
  if (!outcome) return undefined
  const retry = outcomeRetry(item, own)
  return { outcome, ...(own && { failure: own.failure }), ...(retry && { retry }) }
}

/**
 * Where Try again takes an outcome: the same payee and amount, as the payment notice's does. The
 * page's own payment, while it holds it, also pays a contact's request again. None for a send with
 * no @tag, or a withdrawal to another chain, whose network the pay sheet can't show again.
 */
export function outcomeRetry(
  item: ActivityItem | undefined,
  payment: EnginePayment | undefined,
): Retry | undefined {
  if (payment?.kind === "send" || payment?.kind === "createPaylink" || payment?.kind === "withdraw")
    return retryOf(payment)
  switch (item?.kind) {
    case "transfer": {
      const { tag } = item.counterparty
      return tag ? { kind: "tag", tag, amount: dollarsOf(figure(item)) } : undefined
    }
    case "paylink":
      return item.created ? { kind: "link", amount: dollarsOf(figure(item)) } : undefined
    case "withdrawal":
      // Its figure is the asset's units, which the pay sheet would send as dollars.
      if (item.invest) return { kind: "investWithdraw", address: item.address, ...item.invest }
      return item.network
        ? undefined
        : { kind: "address", address: item.address, amount: dollarsOf(figure(item)), gas: "0" }
    case "savingsMove": {
      if (item.move === "switch") return undefined
      // A move in pays its fee on top and a move out pays it from what lands, so Savings' figure
      // is the one to type again, after MAX too. The wallet's figure and a restored run's amount
      // hold the fee, so a move whose vault isn't priced yet opens with no figure.
      const typed = item.savings.amount.replace(/^[+-]/, "")
      return {
        kind: "move",
        direction: item.move,
        ...(typed.startsWith("$") && { amount: dollarsOf(typed) }),
        ...(item.vault && { vault: item.vault }),
      }
    }
    default:
      return undefined
  }
}
