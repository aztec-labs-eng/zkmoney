// A move between the wallet and Savings, composed as the web's move sheet composes it
// (web-wallet's `MoveFundsSheet`): its direction, its line, its draft, its price and its problems.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  AMOUNT_MAX_DECIMALS,
  decimalPlaces,
  holdingRow,
  isDecimalAmount,
  loadRecords,
  moveLine,
  moveLines,
  termsAccepted,
  type Lookup,
  type QueryState,
  type Session,
} from "@obsidion/front-core/headless"
import type {
  MovePriceRequest,
  SheetQuote,
} from "@obsidion/wallet-features/flows/savings/movePrice"
import {
  savingsMoveDirection,
  savingsMoveDraft,
  savingsMoveProblems,
  type SavingsMoveDraft,
  type SavingsMoveInput,
  type SavingsMoveProblem as MoveProblem,
} from "@obsidion/wallet-features/flows/savings/moveRules"
import { moveOperationId } from "@obsidion/wallet-features/flows/savings/movesSession"
import { withdrawalLimitRefusal } from "@obsidion/wallet-features/limits/withdrawalLimit"
import { parseUnits, type Address } from "viem"
import type {
  EngineDollars,
  SavingsMove,
  SavingsMoveAsk,
  SavingsMoveProblem,
  SavingsMoveQuote,
  Sent,
} from "../protocol"
import type { MobilePage } from "./session"

/** What a move reads and runs on: the account's Session, and the caps on its page's chain. */
export type SavingsMoveSession = Pick<
  Session,
  | "savingsLine"
  | "balances"
  | "movePrice"
  | "moveQuote"
  | "moveCommands"
  | "withdrawals"
  | "termsAcceptances"
  | "accountSync"
> & {
  page: {
    config: Pick<MobilePage["config"], "holdingCopy">
    chain: Pick<MobilePage["chain"], "currentTxAmountCap" | "txAmountCap">
  }
}

const dollars = (atomic: bigint): EngineDollars => ({
  atomic: atomic.toString(),
  decimals: DEFAULT_DECIMALS,
})

/** The typed figure in dollars, as the web's sheet reads it: none unless it is a positive amount. */
function typed(text: string): bigint | undefined {
  if (!isDecimalAmount(text) || decimalPlaces(text) > AMOUNT_MAX_DECIMALS) return undefined
  const amount = parseUnits(text, DEFAULT_DECIMALS)
  return amount > 0n ? amount : undefined
}

/** The move's figures from what the account holds now, before its price. */
async function compose(session: SavingsMoveSession, ask: SavingsMoveAsk) {
  const savings = session.savingsLine.get()
  const direction = savingsMoveDirection(savings, ask.direction)
  const picked = moveLine(savings, direction, ask.holding)
  const row = picked && holdingRow(picked, session.page.config.holdingCopy)
  const { chain } = session.page
  const [mainCap, sharesCap] = await Promise.all([
    bestEffort("unknown", chain.currentTxAmountCap.read()),
    picked && bestEffort("unknown", chain.txAmountCap(picked.line.held.portal as Address).read()),
  ])
  const wallet = session.balances.view.get()
  const known = wallet.readThisSession && !session.accountSync.balance.get()?.rebuilding
  const input: SavingsMoveInput = {
    direction,
    savings,
    picked,
    into: undefined,
    main: known ? wallet.main?.atomic ?? 0n : undefined,
    mainCap,
    sharesCap,
    terms: direction === "in" ? row : undefined,
    amount: ask.max ? undefined : typed(ask.amount),
    maxed: ask.max === true,
  }
  const draft = savingsMoveDraft(input)
  return { direction, picked, row, input, draft, request: priceRequest(input, draft) }
}

/** The shared price request for the draft's burn, as the web's sheet makes it; none until priceable. */
function priceRequest(
  input: SavingsMoveInput,
  draft: SavingsMoveDraft,
): MovePriceRequest | undefined {
  const { burn, feeOnTop, priceable, assetDecimals } = draft
  if (!input.picked || burn === undefined || !priceable || assetDecimals === undefined)
    return undefined
  return { line: input.picked.line.id, direction: input.direction, burn, feeOnTop, assetDecimals }
}

function problemView(problem: MoveProblem): SavingsMoveProblem {
  switch (problem.kind) {
    case "feeOverspent":
      return { kind: problem.kind, amount: dollars(problem.amount) }
    case "price":
      return { kind: problem.kind, ...(problem.fee !== undefined && { fee: dollars(problem.fee) }) }
    default:
      return problem
  }
}

/** Reads the move's price fresh, as the web's sheet does once the typed figure holds still. */
export async function quoteSavingsMove(
  session: SavingsMoveSession,
  ask: SavingsMoveAsk,
): Promise<SavingsMoveQuote> {
  const { direction, row, input, draft, request } = await compose(session, ask)
  const price: Lookup<SheetQuote> = request
    ? await session
        .movePrice(request)
        .read()
        .then(
          (value) => ({ status: "answered", value }),
          (error: unknown) => ({ status: "failed", error }),
        )
    : { status: "idle" }
  const quoted = price.status === "answered" ? price.value : undefined
  const words = row?.words
  const accepted =
    direction === "in" &&
    termsAccepted(
      (await bestEffort("unknown", loadRecords(session.termsAcceptances.view))) ?? [],
      row,
    )
  const { withdrawalFee, feeBeneficiary } = quoted?.quote ?? {}
  return {
    direction,
    ...(row && {
      vault: {
        id: row.id,
        ...(row.symbol !== undefined && { symbol: row.symbol }),
        ...(words && { name: words.rateName }),
        ...(row.rate !== undefined && { rate: row.rate.toString() }),
        ...(direction === "in" &&
          words && {
            terms: { provider: words.provider, links: words.terms },
            ...(accepted && { termsAccepted: true as const }),
          }),
      },
    }),
    choices: moveLines(input.savings, direction).map(({ line }) => line.id),
    ...(draft.available !== undefined && { available: dollars(draft.available) }),
    ...(draft.max !== undefined && { max: dollars(draft.max) }),
    feeOnTop: draft.feeOnTop,
    ...(quoted && {
      price: {
        leaves: dollars(quoted.value),
        lands: dollars(quoted.net),
        fee: dollars(quoted.fee),
        ...(withdrawalFee && {
          protocolFee: {
            amount: dollars(withdrawalFee),
            ...(feeBeneficiary && { to: feeBeneficiary }),
          },
        }),
      },
    }),
    problems: savingsMoveProblems(input, price).map(problemView),
  }
}

/** The price the last quote of this move read, as the web's sheet holds it for its review. */
function reviewed(state: QueryState<SheetQuote> | undefined): Lookup<SheetQuote> {
  if (state?.status === "failed") return { status: "failed", error: state.error }
  if (state?.status !== "ready") return { status: "idle" }
  return state.error === undefined
    ? { status: "answered", value: state.value }
    : { status: "failed", error: state.error }
}

/** What the burn itself would throw for the move's first problem: nothing is signed or sent. */
function refusal(problem: MoveProblem, price: Lookup<SheetQuote>, direction: "in" | "out") {
  switch (problem.kind) {
    case "noTerms":
      return new WalletError("move.exitOnly", "the vault's terms have no words")
    case "overVault":
    case "overspent":
    case "feeOverspent":
      return new WalletError("move.overspent", problem.kind)
    case "limit":
      return direction === "in"
        ? withdrawalLimitRefusal(problem.limit)
        : new WalletError("move.overNetworkLimit", problem.limit)
    case "price":
      return price.status === "failed" ? price.error : new WalletError("invariant", "no price")
  }
}

/**
 * Runs the move the person reviewed, as the web's sheet runs it: at the price its last quote read,
 * once its problems, checked again now, allow it. Front-core's move refuses with
 * `move.quoteChanged` before the burn when less would now land than that price says.
 */
export async function moveSavings(session: SavingsMoveSession, move: SavingsMove): Promise<Sent> {
  const { direction, picked, row, input, request } = await compose(session, move)
  if (direction !== move.direction)
    throw new WalletError("move.exitOnly", "Savings lists no vault a move in can go into")
  const price = reviewed(request && session.movePrice(request).get())
  const [problem] = savingsMoveProblems(input, price)
  if (problem) throw refusal(problem, price, direction)
  if (!picked || price.status !== "answered")
    throw new WalletError("move.quoteChanged", "no quote of this move to review")
  if (move.direction === "in" && move.terms !== picked.line.id)
    throw new WalletError("invariant", "a move into Savings without its vault's terms accepted")
  // The person accepted these terms by confirming: later moves into this vault skip the box.
  if (move.direction === "in" && row)
    await bestEffort("unknown", session.termsAcceptances.accept(row))
  const moves = await session.moveCommands?.ready()
  if (!moves) throw new WalletError("account.locked", "moves need a signed-in account")
  const quoted = price.value
  const run = direction === "in" ? moves.add : moves.withdraw
  try {
    const record = await run(picked.line.id, quoted.amount, moveOperationId(), quoted.quote)
    const burn = record.withdrawalLocalId
      ? await session.withdrawals.get(record.withdrawalLocalId)
      : undefined
    if (!burn?.l2TxHash) throw new WalletError("invariant", "the burn has no hash")
    return { txHash: burn.l2TxHash }
  } catch (e) {
    // As the web's sheet: the next quote reads the rail again, not the quote it refused.
    if (e instanceof WalletError && e.code === "move.quoteChanged")
      session.moveQuote?.(picked.line.id, direction, quoted.amount).refresh()
    throw e
  }
}
