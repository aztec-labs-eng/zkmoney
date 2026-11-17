/**
 * The move sheet's Coordinator: the vaults and the amount, MAX, the quote a typed figure waits for,
 * the terms, and the move it sends. The platform supplies its quotes, move commands and error
 * report as ports.
 */
import { holdingUsd } from "../core/services/holdings/holdingFigures"
import type { Moves } from "../core/services/moves/openMoves"
import type { SavingsDirection } from "../core/services/savings/types"
import { bestEffort, WalletError, type ErrorCode } from "./errors"
import { liveStore } from "./liveStore"
import {
  moveFlowTransition,
  type MoveFlowEvent,
  type MoveFlowState,
  type MoveFlowStep,
} from "./moveFlowTransition"
import {
  sheetQuote,
  vaultSwapSheetQuote,
  type MoveAsk,
  type MoveQuoteError,
  type MoveQuoteView,
  type SheetQuote,
} from "./moveQuoteView"
import type { MoveQuote } from "./moveTransition"
import type { QueryEntry } from "./query"
import { memoryStore, type ReadonlyStore } from "./store"

/** How long a typed figure holds before it is quoted. */
const QUOTE_DEBOUNCE_MS = 400

export interface MoveFlowDeps {
  initial: MoveFlowState
  /** A move's quote; absent without Savings. */
  moveQuote?: (
    holdingId: string,
    direction: SavingsDirection,
    amount: bigint,
  ) => QueryEntry<MoveQuote>
  /** A switch's quote; absent where no vault switches. */
  vaultSwapQuote?: (fromId: string, toId: string, amount: bigint) => QueryEntry<MoveQuote>
  /** The account's move commands once they are up; undefined without an account. */
  moves(): Promise<Pick<Moves, "add" | "withdraw" | "vaultSwap"> | undefined>
  /** A new move's operation id. */
  operationId(): string
  /** The burn sequence seeded the move's burn record: past it a cancel is too late. */
  seeded(operationId: string): boolean
  /** The user closed the passkey prompt. */
  isPasskeyCancelled(error: unknown): boolean
  /** The code an error carries, its own or its cause's. */
  failureCodeOf(error: unknown): ErrorCode
  /** Reports a failed move under `context`; a platform without analytics passes a no-op. */
  failed(context: string, error: unknown): void
  /** Shows a failed move's error, reported under `context`. */
  reportError(error: unknown, context: string): void
}

/** What the flow reads from the latest render. */
export interface MoveFlowInputs<Words> {
  view: MoveQuoteView<Words>
  vaultSwapTargets: ReadonlyMap<string, readonly string[]>
  /** The proving attempt the platform reports: started, then finished or cancelled. */
  outcome: { start(stage: string): void; finish(): void; cancel(): void }
  onClose: () => void
}

/** Where the flow opens: its direction, a figure already typed, and a vault picked from its details. */
export interface MoveFlowEntry {
  direction: SavingsDirection
  amount?: string
  holdingId?: string
}

/** The flow's opening state. */
export function moveFlowInitial(entry: MoveFlowEntry): MoveFlowState {
  return {
    revision: 0,
    direction: entry.direction,
    ...(entry.holdingId !== undefined && { chosen: entry.holdingId }),
    amount: { text: entry.amount ?? "", maxed: false },
    step: "amount",
    quoting: false,
    closed: false,
  }
}

/** The tips a quote refused for exceeding the burn, in the burn's units. */
const tipsOf = (err: unknown): bigint | undefined =>
  err instanceof WalletError && err.code === "move.tipsExceedAmount" && err.data?.tips
    ? BigInt(err.data.tips)
    : undefined

const sameAsk = (a: MoveAsk | undefined, b: MoveAsk | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    (Object.keys(a) as (keyof MoveAsk)[]).every((field) => Object.is(a[field], b[field])))

/**
 * Amount entry, review and the sponsored burn of a move between Main and Savings. The typed figure
 * is what leaves the source; the fee comes out of it and the rest lands. Cancel is honored only
 * while the burn is still building.
 */
export function openMoveFlow<Words>(deps: MoveFlowDeps, latest: () => MoveFlowInputs<Words>) {
  const state = memoryStore<MoveFlowState>(deps.initial)
  const s = () => state.get()
  const dispatch = (event: MoveFlowEvent) => state.set(moveFlowTransition(s(), event))
  /** The cancel the running move's build honors. */
  let cancelling: AbortController | undefined
  let pricing:
    | { ask: MoveAsk | undefined; follows: string | undefined; store: ReadonlyStore<undefined> }
    | undefined

  const quoteOf = async (
    ask: MoveAsk,
    amount: bigint,
    signal: AbortSignal,
  ): Promise<SheetQuote> => {
    const { line, direction, picked, intoFigures, assetDecimals } = ask
    if (!line || !deps.moveQuote) throw new WalletError("invariant", "a move without Savings")
    if (intoFigures) {
      if (!deps.vaultSwapQuote || !picked?.price)
        throw new WalletError("invariant", "a swap without its quote or its source's price")
      const quote = await deps.vaultSwapQuote(line.id, intoFigures.line.id, amount).read(signal)
      return vaultSwapSheetQuote(amount, holdingUsd(amount, picked.price), quote, assetDecimals)
    }
    const quote = await deps.moveQuote(line.id, direction, amount).read(signal)
    return sheetQuote(direction, amount, quote, assetDecimals)
  }

  const priceMove = async (ask: MoveAsk, signal: AbortSignal): Promise<SheetQuote> => {
    const { burnAtomic } = ask
    if (!ask.feeOnTop) return quoteOf(ask, burnAtomic, signal)
    // Burn the shortfall on top until the net lands at the typed figure; fees can move between quotes.
    let gross = burnAtomic
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const result = await quoteOf(ask, gross, signal)
        if (result.net >= burnAtomic) return result
        gross += burnAtomic - result.net
      } catch (err) {
        const tips = tipsOf(err)
        if (tips === undefined) throw err
        gross = burnAtomic + tips
      }
    }
    throw new WalletError("savings.feeUnsettled")
  }

  /** Why `ask` could not be priced: the tips refused, in dollars on a move out. */
  const refused = (ask: MoveAsk, err: unknown): MoveQuoteError => {
    const tips = tipsOf(err)
    const { direction, position, worth } = ask
    const fee =
      tips === undefined || direction === "in" || !position || worth === undefined
        ? tips
        : (tips * worth) / (position.shares || 1n)
    return fee === undefined ? {} : { fee }
  }

  const priced = (ask: MoveAsk | undefined): ReadonlyStore<undefined> =>
    liveStore<undefined>(undefined, {
      whileSubscribed() {
        // While MAX holds, the field keeps the last figure it followed.
        const { maxAmount } = latest().view
        if (s().amount.maxed && maxAmount !== undefined) dispatch({ type: "max", text: maxAmount })
        if (!ask) {
          dispatch({ type: "unpriced" })
          return () => {}
        }
        const stale = new AbortController()
        dispatch({ type: "quoting" })
        const timer = setTimeout(() => {
          void priceMove(ask, stale.signal).then(
            (quote) => {
              if (!stale.signal.aborted) dispatch({ type: "priced", key: ask.key, quote })
            },
            (err: unknown) => {
              if (!stale.signal.aborted)
                dispatch({ type: "priced", key: ask.key, error: refused(ask, err) })
            },
          )
        }, QUOTE_DEBOUNCE_MS)
        return () => {
          stale.abort()
          clearTimeout(timer)
        }
      },
    })

  return {
    state: state.readonly,
    /** The flow runs nothing of its own until a view reads its quote. */
    start(_shown: AbortSignal) {},

    /**
     * The quote of `ask`, read while subscribed once it has held for 400 ms and kept through
     * `priced`. A new ask, or a new figure for MAX to follow, drops the wait and any quote still
     * out; no ask clears the last quote.
     */
    quote(ask: MoveAsk | undefined): ReadonlyStore<undefined> {
      const follows = s().amount.maxed ? latest().view.maxAmount : undefined
      if (pricing && sameAsk(pricing.ask, ask) && pricing.follows === follows) return pricing.store
      pricing = { ask, follows, store: priced(ask) }
      return pricing.store
    },

    go(step: Exclude<MoveFlowStep, "working">) {
      dispatch({ type: "go", step })
    },
    typed(text: string) {
      dispatch({ type: "typed", text })
    },
    /** MAX: the field takes the balance to the cent, and follows it while it holds. */
    max() {
      dispatch({ type: "max", text: latest().view.maxAmount ?? s().amount.text })
    },
    /** The vault the move goes through: the figure shown stays, and MAX lets go. */
    pickSource(holdingId: string) {
      const { view, vaultSwapTargets } = latest()
      const { into } = s()
      dispatch({
        type: "source",
        holdingId,
        text: view.text,
        dropInto: into !== undefined && !vaultSwapTargets.get(holdingId)?.includes(into),
      })
    },
    /** The vault a move out switches into; Main Account without one. */
    pickDestination(holdingId?: string) {
      dispatch({ type: "destination", holdingId })
    },
    /** Accepts the terms of the vault the funds go into, or takes the acceptance back. */
    accept(accepted: boolean) {
      dispatch({ type: "terms", holdingId: accepted ? latest().view.termsRow?.id : undefined })
    },

    /**
     * Sends the review's move. A quote that changed since the review brings it back with the new
     * figures, and nothing is sent.
     */
    async submit() {
      const { view, outcome } = latest()
      const { quoted, line, intoFigures, direction, assetDecimals, key } = view
      if (!view.valid || view.termsNeeded || quoted === undefined || !line) return
      if (s().step === "working") return
      outcome.start("building")
      const operationId = deps.operationId()
      const cancel = (cancelling = new AbortController())
      dispatch({ type: "submitted", operationId })
      try {
        const moves = await deps.moves()
        if (!moves) throw new WalletError("account.locked", "moves need a signed-in account")
        if (intoFigures) {
          const toId = intoFigures.line.id
          await moves.vaultSwap(
            line.id,
            toId,
            quoted.amount,
            operationId,
            quoted.quote,
            cancel.signal,
          )
        } else {
          const move = direction === "in" ? moves.add : moves.withdraw
          await move(line.id, quoted.amount, operationId, quoted.quote, cancel.signal)
        }
        outcome.finish()
        if (!s().closed) latest().onClose()
      } catch (e) {
        // A cancel taken after the burn went out stops nothing: what the burn then throws is shown.
        const cancelled = cancel.signal.aborted && deps.failureCodeOf(e) === "aborted"
        if (cancelled || deps.isPasskeyCancelled(e)) {
          outcome.cancel()
          if (!s().closed) dispatch({ type: "returned" })
          return
        }
        outcome.finish()
        if (e instanceof WalletError && e.code === "move.quoteChanged") {
          if (s().closed) return
          const entry = intoFigures
            ? deps.vaultSwapQuote?.(line.id, intoFigures.line.id, quoted.amount)
            : deps.moveQuote?.(line.id, direction, quoted.amount)
          entry?.refresh()
          const now = entry && (await bestEffort("unknown", entry.read()))
          if (s().closed) return
          if (now && assetDecimals !== undefined) {
            const next = intoFigures
              ? vaultSwapSheetQuote(quoted.amount, quoted.value, now, assetDecimals)
              : sheetQuote(direction, quoted.amount, now, assetDecimals)
            dispatch({ type: "requoted", key, quote: next })
          }
          dispatch({ type: "returned" })
          return
        }
        deps.failed("savings:move", e)
        if (s().closed) return
        deps.reportError(e, "savings:move")
        dispatch({ type: "returned" })
      }
    },

    /**
     * Stops the running move while its burn still builds, and returns to the review: the web
     * sheet's own Cancel. A platform without one closes the flow instead.
     */
    cancel() {
      cancelling?.abort()
    },

    /**
     * The web hand-off's own leave once the user's part is done: the flow closes and the move runs
     * on under the bell, whatever its stage.
     */
    leave() {
      const { outcome, onClose } = latest()
      outcome.finish()
      dispatch({ type: "closed" })
      onClose()
    },

    /** Closing while the burn builds cancels it; once it is seeded, the bell carries it. */
    close() {
      const { outcome, onClose } = latest()
      const { step, running } = s()
      if (step === "working" && running) {
        if (deps.seeded(running.operationId)) outcome.finish()
        else cancelling?.abort()
      }
      dispatch({ type: "closed" })
      onClose()
    },
  }
}

export type MoveFlow = ReturnType<typeof openMoveFlow>
