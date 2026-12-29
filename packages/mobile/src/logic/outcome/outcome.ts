import type {
  ActivityItem,
  EngineActivity,
  EngineFailure,
  EngineL1Wallet,
  EngineSavingsLine,
  QueuedPayment,
  Unsent,
} from "@obsidion/mobile-engine/protocol"
import type { IconName } from "@obsidion/mobile-ds"
import {
  figure,
  moveFigure,
  sheetHead,
  sheetStatus,
  signedFigure,
  type Badge,
} from "../activity/activity.ts"
import { signed } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { decimalAmount, shownAmount, withGas } from "../pay/pay.ts"
import { listedItem, payeeOf, retryOf, type EnginePayment } from "../payment/payment.ts"
import type { Send } from "../payment/sends.ts"
import { rowTime } from "../time/time.ts"
import { copy } from "./outcome.copy.ts"

/** A failed payment's outcome sheet, Paper's M1.4. */
export interface Outcome {
  icon: IconName
  title: string
  subtitle?: string
  /** Signed for the balance, and struck out unless `standing`: its money never moved. */
  amount: string
  /**
   * The status of a payment that still stands, in place of Failed: a paylink a cancel left, as its
   * row and its detail sheet show it.
   */
  standing?: Badge
  /** Between the figure and the status: whom it was for, its message, or when it started. */
  facts: readonly (readonly [label: string, value: string])[]
  tile: { title: string; body: string }
}

/**
 * Where Try again takes a failed payment: the pay sheet to the same payee, the move sheet, or the
 * withdraw sheet of the investing asset `symbol` names, with the figure that was typed when it is
 * known, or the claim sheet on the same paylink.
 */
export type Retry =
  | NonNullable<ReturnType<typeof retryOf>>
  | { kind: "move"; direction: "in" | "out"; amount?: string; vault?: string }
  | { kind: "investWithdraw"; symbol: string; address: string; amount: string }
  | { kind: "claim" }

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

/**
 * An item's figure signed for the balance, in cents as its tile names it. A figure that isn't whole
 * dollars, such as `<$0.01`, keeps the row's own sign.
 */
const signedCents = (item: ActivityItem) => {
  const amount = inCents(figure(item))
  return amount === figure(item) ? signedFigure(item) : signed(amount, item.direction)
}

/** Why a failed payment's money never left: zk.money closed before it went out, or it failed. */
const unsentBy = (failure: EngineFailure | undefined): Unsent =>
  failure?.code === "tx.interrupted" ? "closed" : "failed"

/** A payment whose money never left, as its outcome names it. */
interface Unmoved {
  /** In cents, as its tile names it: `$25.00`. */
  amount: string
  /** The figure the sheet strikes, when the row's differs from `-{amount}`. */
  struck?: string
  unsent: Unsent
  /** When it started. None for a queued payment a restart dropped, which never started. */
  when?: string | undefined
  note?: string | undefined
}

const at = (when: string | undefined) => (when ? { subtitle: when } : {})

const noted = (note: string | undefined) => (note ? [[copy.facts.message, note] as const] : [])

/** A send's outcome, from its row, Wallet's row or the pay sheet. */
const sendOutcome = (send: Unmoved & { name: string }): Outcome => ({
  icon: "arrow-up-right",
  title: fill(copy.send.title, { name: send.name }),
  ...at(send.when),
  amount: send.struck ?? signed(send.amount, "out"),
  facts: [[copy.facts.to, send.name], ...noted(send.note)],
  tile: { title: copy.send.tile, body: fill(copy.send[send.unsent], { amount: send.amount }) },
})

/** A made paylink's outcome, from its row or the pay sheet. */
const linkOutcome = (link: Unmoved): Outcome => ({
  icon: "link",
  title: copy.paylink.title,
  ...at(link.when),
  amount: link.struck ?? signed(link.amount, "out"),
  facts: noted(link.note),
  tile: {
    title: copy.paylink.tile,
    body: fill(copy.paylink[link.unsent], { amount: link.amount }),
  },
})

/** A withdrawal's outcome, from its row or the pay sheet. `invested` for one from Investments. */
const withdrawalOutcome = (withdrawal: Unmoved & { to: string; invested?: boolean }): Outcome => ({
  icon: "bank",
  title: copy.withdrawal.title,
  ...at(withdrawal.when),
  amount: withdrawal.struck ?? signed(withdrawal.amount, "out"),
  facts: [[copy.facts.to, withdrawal.to]],
  tile: {
    title: copy.withdrawal.tile,
    body: fill((withdrawal.invested ? copy.investWithdrawal : copy.withdrawal)[withdrawal.unsent], {
      amount: withdrawal.amount,
    }),
  },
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
  const struck = signedCents(item)
  switch (item.kind) {
    case "transfer":
      return item.unsent
        ? sendOutcome({ name: item.title, amount, unsent: item.unsent, when, note: item.note })
        : undefined
    case "paylink":
      return item.unsent && item.created
        ? linkOutcome({ amount, struck, unsent: item.unsent, when, note: item.note })
        : undefined
    case "withdrawal":
      return item.unsent
        ? withdrawalOutcome({
            amount,
            struck,
            unsent: item.unsent,
            when,
            to: item.title,
            invested: !!item.invest,
          })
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
 * A send's, a paylink's or a withdrawal's outcome, by the kind of payment the pay sheet makes.
 * `payee` is whom a send or a withdrawal pays. None for any other kind.
 */
function paidOutcome(
  kind: string,
  unmoved: Unmoved,
  payee: string | undefined,
): Outcome | undefined {
  switch (kind) {
    case "send":
      return sendOutcome({ ...unmoved, name: payee ?? "" })
    case "createPaylink":
      return linkOutcome(unmoved)
    case "withdraw":
      return withdrawalOutcome({ ...unmoved, to: payee ?? "" })
    default:
      return undefined
  }
}

/**
 * The outcome of a failed payment Wallet carries, which its tile opens, and a send's row on Wallet
 * before Activity lists it: a send, a paylink, a withdrawal or a claim. A failed payment's money
 * never left. None for a move or a withdrawal from Investments, whose outcome needs its row. A
 * withdrawal names a saved wallet.
 */
export function paymentOutcome(
  payment: EnginePayment,
  now: number,
  l1Wallets?: readonly EngineL1Wallet[],
): Outcome | undefined {
  if (payment.step !== "failed") return undefined
  const amount = shownAmount(payment.amount)
  if (payment.kind === "claimPaylink") return claimOutcome({ amount, from: payeeOf(payment) })
  const unmoved = { amount, unsent: unsentBy(payment.failure), when: rowTime(payment.since, now) }
  return paidOutcome(payment.kind, unmoved, payeeOf(payment, l1Wallets))
}

/**
 * The outcome of a queued payment a restart dropped before it went, which its tile opens: zk.money
 * closed before it went out. None for a move, which names no direction.
 */
export const droppedOutcome = (
  dropped: QueuedPayment,
  l1Wallets?: readonly EngineL1Wallet[],
): Outcome | undefined =>
  paidOutcome(
    dropped.kind,
    { amount: shownAmount(dropped.amount), unsent: "closed" },
    payeeOf(dropped, l1Wallets),
  )

/**
 * The outcome of the payment the pay sheet confirmed, which went and didn't go through before Wallet
 * carried it: the sheet becomes it, Paper's M1.2 and M3.1. `payee` is whom a send or a withdrawal
 * pays, as the sheet names it. None for a request link, a move or a withdrawal from Investments,
 * whose sheets aren't the pay sheet.
 */
export function confirmedOutcome(
  { request, confirmedAt }: Pick<Send, "request" | "confirmedAt">,
  payee: string | undefined,
  failure: EngineFailure | undefined,
  now: number,
): Outcome | undefined {
  const { params } = request
  // A withdrawal's ETH for gas would have left the balance beside its amount.
  const gas = request.method === "withdraw" ? BigInt(request.params.gas ?? "0") : 0n
  const unmoved = {
    amount: shownAmount(withGas(params.amount, gas)),
    unsent: unsentBy(failure),
    when: rowTime(confirmedAt, now),
    note: "note" in params ? params.note : undefined,
  }
  return paidOutcome(request.method, unmoved, payee)
}

/** A claim that didn't go through, which its sheet becomes: Paper's M6.1. `from` has its @. */
export const claimOutcome = (claim: { amount: string; from?: string | undefined }): Outcome => ({
  icon: "link",
  title: copy.claim.title,
  ...(claim.from && { subtitle: fill(copy.claim.subtitle, { tag: claim.from }) }),
  amount: signed(inCents(claim.amount), "in"),
  facts: claim.from ? [[copy.facts.from, claim.from]] : [],
  tile: { title: copy.claim.tile, body: copy.claim.failed },
})

/** `today, 08:12`: a row's time inside a line, where its day is lower case. */
const inLine = (ms: number, now: number) => {
  const time = rowTime(ms, now)
  return time.charAt(0).toLowerCase() + time.slice(1)
}

/**
 * A made paylink's cancel that didn't go through, which its sheet becomes: Paper's M7.1, with the
 * paylink's own status in place of the frame's "Not claimed" pill.
 */
export const cancelOutcome = (link: ActivityItem, now: number): Outcome => ({
  icon: "link",
  title: copy.cancel.title,
  subtitle: fill(copy.cancel.subtitle, { when: inLine(link.ts, now) }),
  amount: signedCents(link),
  standing: sheetStatus(link),
  facts: [],
  tile: {
    title: copy.cancel.tile,
    body: fill(copy.cancel.failed, { amount: inCents(figure(link)) }),
  },
})

/**
 * What an outcome sheet shows: an Activity item's, or for `"payment"` the failed payment Wallet
 * carries, which becomes its row's once Activity lists it. None for an item with no outcome, whose
 * detail sheet shows instead, and none once the payment is no longer the failed one.
 */
export function shownOutcome(
  opened: ActivityItem | "payment",
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  vaults: readonly EngineSavingsLine[] | undefined,
  now: number,
  l1Wallets?: readonly EngineL1Wallet[],
): ShownOutcome | undefined {
  const listed = payment && listedItem(payment, activity)
  const item = opened === "payment" ? listed : opened
  // Report sends the failure only while the page holds it: the payment the item is the row of.
  const own = payment?.step === "failed" && (!item || item.id === listed?.id) ? payment : undefined
  // A claim's row has no outcome, so the claim's own stands in while the page holds its failure.
  const outcome =
    item && own?.kind !== "claimPaylink"
      ? itemOutcome(item, vaults, now)
      : own && paymentOutcome(own, now, l1Wallets)
  if (!outcome) return undefined
  const retry = outcomeRetry(item, own)
  return { outcome, ...(own && { failure: own.failure }), ...(retry && { retry }) }
}

/**
 * Where Try again takes an outcome: the same payee and amount, as the payment notice's does. The
 * page's own payment, while it holds it, also pays a contact's request again, and its claim claims
 * again. None for a send with no @tag, or a withdrawal to another chain, whose network the pay sheet
 * can't show again.
 */
export function outcomeRetry(
  item: ActivityItem | undefined,
  payment: EnginePayment | undefined,
): Retry | undefined {
  if (payment?.kind === "send" || payment?.kind === "createPaylink" || payment?.kind === "withdraw")
    return retryOf(payment)
  if (payment?.kind === "claimPaylink") return { kind: "claim" }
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
