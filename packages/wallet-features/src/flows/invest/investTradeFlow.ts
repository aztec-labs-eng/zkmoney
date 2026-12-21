import {
  WalletError,
  memoryStore,
  type MoveDirection,
  type MoveQuote,
  type MoveQuotes,
  type QueryEntry,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { moveOperationId } from "../savings/movesSession"
import type { InvestTradeRequest } from "./investTrade"
import {
  investWithdrawTransition,
  type InvestWithdrawEvent,
  type InvestWithdrawState,
} from "./investWithdraw"

export type InvestTradeQuotes = (request: InvestTradeRequest) => QueryEntry<MoveQuote>

/** What a trade costs and lands, priced on L1 as a move of the asset's rail is. */
export const investTradeQuotes =
  (quotes: MoveQuotes): InvestTradeQuotes =>
  ({ asset, direction, amount }) =>
    quotes(asset, direction, amount)

export interface InvestTradeFlow {
  /** The sheet's step: the form, the review of a quoted trade, or the burn being sent. */
  state: ReadonlyStore<InvestWithdrawState>
  start(signal: AbortSignal): void
  review(): void
  back(): void
  /** Sends the reviewed trade. Resolves to whether its burn was mined. */
  confirm(request: InvestTradeRequest, quote: MoveQuote): Promise<boolean>
}

/**
 * A trade sheet's steps and its burn, as a withdraw sheet's. A burn that does not go out returns
 * to the review: a passkey the person closed says nothing, a price past the reviewed floor loads
 * the quote again, past its cache, and shows it, and anything else is reported.
 */
export function openInvestTradeFlow(
  session: Pick<Session, "moveCommands" | "investTradeQuote">,
  latest: () => {
    /** Prices the sheet's trade again, so the review shows what it lands now. */
    requote(): void
    cancelled(error: unknown): boolean
    failed(error: unknown): void
  },
): InvestTradeFlow {
  const state = memoryStore<InvestWithdrawState>({ phase: "form" })
  const dispatch = (event: InvestWithdrawEvent) =>
    state.set(investWithdrawTransition(state.get(), event))
  const send = async (
    direction: MoveDirection,
    asset: string,
    amount: bigint,
    quote: MoveQuote,
  ) => {
    const moves = await session.moveCommands?.ready()
    if (!moves) throw new WalletError("account.locked", "a trade needs a signed-in account")
    const move = direction === "in" ? moves.add : moves.withdraw
    await move(asset, amount, moveOperationId(), quote)
  }
  return {
    state: state.readonly,
    start() {},
    review: () => dispatch({ type: "review" }),
    back: () => dispatch({ type: "back" }),
    async confirm({ asset, direction, amount }, quote) {
      if (state.get().phase !== "review") return false
      dispatch({ type: "confirm" })
      const { requote, cancelled, failed } = latest()
      try {
        await send(direction, asset, amount, quote)
        return true
      } catch (error) {
        const requoted = error instanceof WalletError && error.code === "move.quoteChanged"
        if (requoted) {
          session.investTradeQuote?.({ asset, direction, amount }).refresh()
          requote()
        } else if (!cancelled(error)) failed(error)
        dispatch({ type: "stopped", requoted })
        return false
      }
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** What a buy or a sale of an investing asset costs and lands; null for a visitor. */
    investTradeQuote: InvestTradeQuotes | null
  }
}
