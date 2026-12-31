import type {
  EngineBalance,
  EngineDollars,
  EngineFailure,
  EngineSavingsLine,
  SavingsMove,
  SavingsMoveAsk,
  SavingsMoveProblem,
  SavingsMoveQuote,
} from "@obsidion/mobile-engine/protocol"
import { dollars, feeDollars, maxAmount, signed } from "../amount/amount.ts"
import type { EnginePayment } from "../payment/payment.ts"
import { fill, sentences } from "../fill/fill.ts"
import { decimalAmount } from "../pay/pay.ts"
import { copy } from "./savingsMove.copy.ts"

/** `in` adds the wallet's money to Savings, `out` moves Savings' money to the wallet. */
export type MoveDirection = SavingsMoveAsk["direction"]

/** The amount step's form: the typed figure, or MAX, whose figure the field then shows. */
export interface MoveForm {
  amount: string
  max: boolean
}

/**
 * The form once the vault changes. Moving out, MAX was the last vault's, so its figure stays as
 * typed; moving in, MAX is the Wallet's whatever the vault, so it stays on, unlike the web's sheet,
 * which clears it both ways.
 */
export const formOnVault = (direction: MoveDirection, form: MoveForm): MoveForm =>
  direction === "in" ? form : { ...form, max: false }

/**
 * The page's quote request for the form as it stands, through the vault the person picked. Until
 * they pick one, the page picks it, as the web's does.
 */
export const moveAsk = (
  direction: MoveDirection,
  form: MoveForm,
  holding?: string,
): SavingsMoveAsk => ({
  direction,
  ...(holding !== undefined && { holding }),
  amount: decimalAmount(form.amount),
  ...(form.max && { max: true as const }),
})

/**
 * The vaults the person can pick for a move in `direction`: the quote's choices, in its order,
 * which is Savings'.
 * None while there is only one, which the head names, and none from a quote the page turned the
 * other way, as when Savings only lets money out.
 */
export function vaultChoices(
  direction: MoveDirection,
  quote: SavingsMoveQuote | undefined,
  lines: readonly EngineSavingsLine[] | undefined,
): EngineSavingsLine[] {
  if (quote?.direction !== direction) return []
  const vaults = quote.choices.flatMap((id) => lines?.find((line) => line.id === id) ?? [])
  return vaults.length > 1 ? vaults : []
}

/**
 * The vault picked, while this move's quote still offers it. A vault Try again stored can have left
 * the choices since: then none, and the page picks one.
 */
export const offeredVault = (
  direction: MoveDirection,
  holding: string | undefined,
  quote: SavingsMoveQuote | undefined,
) =>
  holding !== undefined && quote?.direction === direction && !quote.choices.includes(holding)
    ? undefined
    : holding

/**
 * The quote the amount step shows: the page's reply to this ask, else its last while that was for
 * the vault picked, so another vault's figures never stand in for it.
 */
export const shownQuote = (
  holding: string | undefined,
  quote: SavingsMoveQuote | undefined,
  last: SavingsMoveQuote | undefined,
) => quote ?? (holding === undefined || last?.vault?.id === holding ? last : undefined)

/**
 * The quote whose source figures, `available` and `max`, hold for the move as picked: the page's
 * reply to this ask, else its last while that read the same source. Moving in, the source is the
 * Wallet, whatever the vault, so a change of vault keeps them; moving out, it is the vault picked.
 * A reply the page turned the other way, as for a vault closed to money in, reads the other source.
 */
export function sourceQuote(
  direction: MoveDirection,
  holding: string | undefined,
  quote: SavingsMoveQuote | undefined,
  last: SavingsMoveQuote | undefined,
) {
  if (quote) return quote.direction === direction ? quote : undefined
  if (last?.direction !== direction) return undefined
  return direction === "in" || holding === undefined || last.vault?.id === holding
    ? last
    : undefined
}

/**
 * What the source holds: the source quote's, else, moving out of a vault the page has not quoted
 * yet, Savings' line for it, which the engine works out from the same shares as the quote's. A swap
 * the web started out of that vault counts in the line until it lands, and in no quote.
 */
export const heldFigure = (
  direction: MoveDirection,
  holding: string | undefined,
  source: SavingsMoveQuote | undefined,
  lines: readonly EngineSavingsLine[] | undefined,
) =>
  source
    ? source.available
    : direction === "out" && holding !== undefined
    ? lines?.find(({ id }) => id === holding)?.balance
    : undefined

/** A debit or a fee, rounded up to the cent, so it never reads as less than it is. */
const debit = (figure: EngineDollars) => feeDollars(figure.atomic, figure.decimals)
/** A credit, floored to the cent, so it never reads as more than lands. */
const credit = (figure: EngineDollars) => dollars(figure.atomic, figure.decimals)

/** The vault's name: the profile's for its rate, else Savings. */
const vaultName = (quote: SavingsMoveQuote | undefined) => quote?.vault?.name ?? copy.savings

/** The vault's yearly rate as the page words it on Savings' lines (`rateText`), once read. */
const vaultRate = (quote: SavingsMoveQuote | undefined, lines?: readonly EngineSavingsLine[]) =>
  quote?.vault && lines?.find(({ id }) => id === quote.vault?.id)?.rateText

/** The amount step's head: the move, then the vault it goes into with its rate, or comes from. */
export function amountHead(
  direction: MoveDirection,
  quote: SavingsMoveQuote | undefined,
  lines?: readonly EngineSavingsLine[],
): { title: string; subtitle?: string } {
  const title = copy.title[direction]
  if (!quote?.vault) return { title }
  const vault = vaultName(quote)
  if (direction === "out") return { title, subtitle: fill(copy.from, { vault }) }
  const rate = vaultRate(quote, lines)
  return {
    title,
    subtitle: rate ? fill(copy.earns, { rate, vault }) : fill(copy.intoUnrated, { vault }),
  }
}

/** What the source holds, under the figure. */
export const availableText = (direction: MoveDirection, held: EngineDollars | undefined) =>
  held && fill(copy.available[direction], { amount: credit(held) })

/** The figure MAX puts in the field, once the page says what MAX moves. */
export const maxText = (quote: SavingsMoveQuote | undefined) =>
  quote?.max && maxAmount(quote.max.atomic, quote.max.decimals)

/**
 * Max is offered once the page says what it moves, and while a vault the page has not quoted yet
 * holds money, whose figure comes with its quote.
 */
export const maxOffered = (source: SavingsMoveQuote | undefined, held: EngineDollars | undefined) =>
  !!maxText(source) || (!source && !!held && BigInt(held.atomic) > 0n)

/**
 * Where the network fee comes from, when it comes off what lands: on a move out, and on MAX in. A
 * move in that isn't MAX has no note, as the fee goes on top and its review shows it. Paper's S2
 * draws a note there, which the app leaves out.
 */
export function feeNote(direction: MoveDirection, max: boolean): string | undefined {
  if (direction === "out") return copy.feeNote.out
  return max ? copy.feeNote.inMax : undefined
}

/**
 * A problem in words, as the web's move sheet says it. The public limit goes unnamed: its figure is
 * core's, which the app doesn't bundle.
 */
export function problemWords(problem: SavingsMoveProblem, direction: MoveDirection): string {
  switch (problem.kind) {
    case "noTerms":
      return copy.problem.noTerms
    case "overVault":
      return copy.problem.overVault
    case "overspent":
      return copy.problem.overspent[direction]
    case "feeOverspent":
      return fill(copy.problem.feeOverspent, { amount: debit(problem.amount) })
    case "limit":
      return copy.problem.limit[problem.limit]
    case "price":
      return problem.fee
        ? fill(copy.problem.fee, { fee: debit(problem.fee) })
        : copy.problem.feeUnread
  }
}

const SHORTFALL = new Set<SavingsMoveProblem["kind"]>(["overspent", "overVault", "feeOverspent"])

/**
 * The review's words, as the web's: the shortfall and the price's error, each once it applies. A
 * problem of another kind that came up since the amount step shows as that step showed it.
 */
export function reviewProblems(quote: SavingsMoveQuote, direction: MoveDirection): string[] {
  const shortfall = quote.problems.find(({ kind }) => SHORTFALL.has(kind))
  const price = quote.problems.find(({ kind }) => kind === "price")
  const shown = [shortfall, price].filter((problem) => problem !== undefined)
  const [first] = quote.problems
  if (shown.length === 0 && first) shown.push(first)
  return shown.map((problem) => problemWords(problem, direction))
}

/** The figure the move names: what lands of a move in with the fee on top, else what leaves. */
function movedFigure(quote: SavingsMoveQuote, direction: MoveDirection): string | undefined {
  const { price } = quote
  if (!price) return undefined
  return direction === "in" && quote.feeOnTop ? credit(price.lands) : debit(price.leaves)
}

/** The review's head: the move with its figure, then the vault, with its rate on a move in. */
export function reviewHead(
  direction: MoveDirection,
  quote: SavingsMoveQuote,
  lines?: readonly EngineSavingsLine[],
): { title: string; subtitle: string } {
  const vault = vaultName(quote)
  const rate = vaultRate(quote, lines)
  return {
    title: fill(copy.reviewTitle[direction], { amount: movedFigure(quote, direction) ?? "" }),
    subtitle:
      direction === "out"
        ? fill(copy.from, { vault })
        : rate
        ? fill(copy.into, { vault, rate })
        : fill(copy.intoUnrated, { vault }),
  }
}

/** A row of the review and of the move once it is on its way. `credit` shows in the good color. */
export interface MoveRow {
  label: string
  value: string
  credit?: true
}

/**
 * The review's rows, each figure signed by its effect on its account: a move in shows the amount,
 * the network fee, what leaves the wallet and what lands in Savings, and a move out what leaves
 * Savings, the fee and what lands in the wallet. Then about how long it takes. None until priced.
 */
export function reviewRows(quote: SavingsMoveQuote, direction: MoveDirection): MoveRow[] {
  const { price } = quote
  if (!price) return []
  const fee = { label: copy.rows.fee, value: signed(debit(price.fee), "out") }
  const leaves = { label: copy.rows.leaves[direction], value: signed(debit(price.leaves), "out") }
  const lands = {
    label: copy.rows.lands[direction],
    value: signed(credit(price.lands), "in"),
    credit: true as const,
  }
  const arrives = { label: copy.rows.arrives, value: copy.arrives }
  if (direction === "out") return [leaves, fee, lands, arrives]
  const amount = { label: copy.rows.amount, value: signed(movedFigure(quote, direction)!, "out") }
  return [amount, fee, leaves, lands, arrives]
}

/** The rows once the move is on its way: what left, and what lands. */
export function doneRows(quote: SavingsMoveQuote, direction: MoveDirection): MoveRow[] {
  const { price } = quote
  if (!price) return []
  return [
    { label: copy.done.left[direction], value: signed(debit(price.leaves), "out") },
    { label: copy.rows.lands[direction], value: signed(credit(price.lands), "in"), credit: true },
  ]
}

/** The move's words while it asks for the passkey and runs: `Adding $1,000.00 to Savings`. */
export const movingWords = (quote: SavingsMoveQuote, direction: MoveDirection) =>
  fill(copy.what[direction], { amount: movedFigure(quote, direction) ?? "" })

/** The words once the move is on its way, naming what lands. */
export const doneWords = (quote: SavingsMoveQuote, direction: MoveDirection) => ({
  title: copy.done.title[direction],
  body: fill(copy.done.body[direction], { amount: quote.price ? credit(quote.price.lands) : "" }),
})

/**
 * The vault's terms the review asks the person to accept: none on a move out, and none once this
 * account already accepted this vault's terms on this phone.
 */
export const reviewTerms = (direction: MoveDirection, quote: SavingsMoveQuote) =>
  direction === "in" && !quote.vault?.termsAccepted ? quote.vault?.terms : undefined

/**
 * The move the review confirms: the figure it showed, or MAX, at the price its quote read, through
 * the vault it named. None while it can't go: unpriced, with a problem, or into Savings with the
 * vault's terms unaccepted. `acceptedFor` is the vault whose terms the person ticked in this sheet,
 * since one provider's terms never stand for another's, as on the web.
 */
export function moveRequest(
  ask: SavingsMoveAsk,
  quote: SavingsMoveQuote | undefined,
  acceptedFor: string | undefined,
): SavingsMove | undefined {
  if (!quote?.price || quote.problems.length > 0 || quote.direction !== ask.direction) return
  const vault = quote.vault
  const through = vault && { holding: vault.id }
  if (ask.direction === "out") return { ...ask, ...through, direction: "out" }
  return vault?.terms && (vault.termsAccepted || acceptedFor === vault.id)
    ? { ...ask, ...through, direction: "in", terms: vault.id }
    : undefined
}

/**
 * What a move's price reads from the account: the wallet's balance and what each Savings vault
 * holds, offers and earns. The sheet prices its move again when this changes, such as once the
 * reads that were still loading when it opened finish.
 */
export const quoteSource = (
  balance: Pick<EngineBalance, "atomic" | "complete" | "rebuilding"> | undefined,
  lines: readonly EngineSavingsLine[] | undefined,
) =>
  JSON.stringify([
    balance?.atomic,
    balance?.complete,
    balance?.rebuilding,
    lines?.map(({ id, balance, rate, open }) => [id, balance?.atomic, rate, open]),
  ])

/**
 * What the page's reply to `ask` is kept under, as JSON the quote hook parses back to ask again. A
 * change of amount, MAX or vault is a new ask.
 */
export const askKey = (ask: SavingsMoveAsk) => JSON.stringify(ask)

/** The quote hook's `fresh` and `pricing` for the ask `key` at `source`, from the page's reply. */
export const priceState = (
  reply: { key: string; source: string } | undefined,
  key: string,
  source: string,
  held: boolean,
) => {
  const fresh = reply?.key === key && reply.source === source
  return { fresh, pricing: !held && !fresh }
}

/**
 * Why the move failed: the page's reply, else Wallet's payment, which fails after a reply that
 * sent it when the network later drops its burn.
 */
export const moveFailure = (
  reply: EngineFailure | undefined,
  payment: EnginePayment | undefined,
): EngineFailure | undefined =>
  reply ??
  (payment?.kind === "moveSavings" && payment.step === "failed" ? payment.failure : undefined)

/**
 * The form can go on to its review: a figure above zero, or MAX, priced with no problem, once what
 * it leaves is read.
 */
export const reviewable = (ask: SavingsMoveAsk, quote: SavingsMoveQuote | undefined) =>
  (ask.max === true || ask.amount !== "") &&
  !!quote?.price &&
  !!quote.available &&
  quote.problems.length === 0 &&
  quote.direction === ask.direction

/**
 * A failed move in words that say whether money moved (CREW.md). `reached`: the network had the
 * move's burn before it failed, so it may have gone through. `general` is the app's words for any
 * failure, which a move that never reached the network follows with "Nothing moved".
 */
export function moveFailureWords(
  failure: EngineFailure,
  { direction, reached, general }: { direction: MoveDirection; reached: boolean; general: string },
): string {
  if (reached) return sentences(copy.failure.reached.title, copy.failure.reached.body)
  switch (failure.code) {
    case "move.quoteChanged":
      return copy.failure.quoteChanged
    case "move.exitOnly":
      return copy.failure.exitOnly
    case "move.overspent":
      return copy.failure.overspent[direction]
    case "move.overNetworkLimit":
    case "withdraw.overNetworkMax":
      return copy.failure.overNetwork
    case "withdraw.overPublicLimit":
      return copy.failure.overLimit
    case "withdraw.limitUnvalued":
      return copy.failure.unvalued
    case "tx.failed":
      return copy.failure.failed
    // The page went away before it answered: the move may still finish, as these words say.
    case "wallet.lost":
      return general
  }
  return sentences(general, copy.failure.nothingMoved)
}
