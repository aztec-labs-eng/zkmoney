// The move flow on the page: front-core's Coordinator for a move between Main and Savings, moved by
// the app's events. It quotes a move and sends none.
import type { HoldingWords } from "@obsidion/config-client"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { isPasskeyCancelled, WalletError } from "@obsidion/core/errors"
import {
  amountProblem,
  checkProtocolCeiling,
  failureCodeOf,
  floorToTypeable,
  memoryStore,
  moveFlowInitial,
  moveOperationId,
  NOMINAL_USD_VALUATION,
  openMoveFlow,
  selectMoveLine,
  selectMoveQuote,
  withdrawalLimitProblem,
  withdrawalMax,
  type MoveFlow,
  type MoveFlowInputs,
  type MoveQuoteView,
  type MoveQuotes,
  type MoveRules,
  type QueryEntry,
  type ReadonlyStore,
  type SavingsLine,
  type VaultSwapQuotes,
  type Withdrawals,
} from "@obsidion/front-core"
import { formatUnits, parseUnits } from "viem"
import type { MoveEntry, MoveFlowEvent, MoveFlowState, MoveView } from "../protocol"
import { sendsNoMove } from "./moves"

/**
 * The web wallet's rules (`moveRules` in `features/savings/MoveFundsSheet/moveFlowDeps.ts`, over
 * `features/limits/withdrawalLimit.ts` and `ui/format.ts`), from front-core's limits.
 */
export const MOVE_RULES: MoveRules = {
  amountAtomic: (text) =>
    text && !amountProblem(text) && Number(text) > 0
      ? parseUnits(text, DEFAULT_DECIMALS)
      : undefined,
  floorToCents: (atomic, decimals) => formatUnits(floorToTypeable(atomic, decimals), decimals),
  withdrawalLimitProblem,
  withdrawalMaxAtomic(spendableAtomic, txAmountCap) {
    const max = withdrawalMax({
      spendableAtomic,
      decimals: DEFAULT_DECIMALS,
      valuation: NOMINAL_USD_VALUATION,
      txAmountCap,
    })
    if (max.status !== "available") return undefined
    return max.bound === "balance" ? spendableAtomic : max.atomic
  },
  sharesBurnLimitProblem: (sharesAtomic, txAmountCap) =>
    checkProtocolCeiling(sharesAtomic, txAmountCap) === "over" ? "protocol" : undefined,
  sharesBurnMax: (shares, txAmountCap) =>
    txAmountCap !== undefined && shares > txAmountCap ? txAmountCap : shares,
}

/** What a move flow reads of the account: its Savings lines, their quotes and the portals' caps. */
export interface MoveReads {
  line: ReadonlyStore<SavingsLine>
  /** The profile's words for each holding: a vault without them takes no funds. */
  words: Readonly<Record<string, HoldingWords>>
  quote: MoveQuotes
  vaultSwapQuote: VaultSwapQuotes
  /** The vaults each holding's shares can swap into. */
  vaultSwapTargets: ReadonlyStore<ReadonlyMap<string, readonly string[]>>
  /** A portal's `TX_AMOUNT_CAP()`. */
  txAmountCap(portal: string): QueryEntry<bigint>
  /** Main's portal. */
  portal: string
}

export interface MoveFlowsDeps {
  /** The signed-in account's reads, and the withdrawals a move's burn is seeded in. */
  account(): { moves: MoveReads; withdrawals: Pick<Withdrawals, "list"> }
  /** Main's balance, once this launch reads it. */
  balance: ReadonlyStore<{ atomic: bigint } | undefined>
}

interface OpenFlow {
  flowId: string
  /** The revision last shown, and the flow it showed as JSON. */
  revision: number
  shown?: string
  flow: MoveFlow
  reads: MoveReads
  /** Drops what the flow follows: its inputs, the cap of its line, and its quote. */
  stop: () => void
}

/** The page proves no move. */
const NO_OUTCOME = { start() {}, finish() {}, cancel() {} }

const capOf = (entry: QueryEntry<bigint>): bigint | undefined => {
  const state = entry.get()
  return state.status === "ready" ? state.value : undefined
}

function shownView(v: MoveQuoteView<HoldingWords>): MoveView {
  const { quoted } = v
  const refused = v.current?.error
  return {
    direction: v.direction,
    ...(v.line && { holdingId: v.line.id }),
    choices: v.choices.map((row) => row.id),
    destinations: v.destinations.map(({ line }) => line.id),
    ...(v.intoFigures && { intoId: v.intoFigures.line.id }),
    ...(v.termsRow && { termsId: v.termsRow.id }),
    ...(v.availableKnown && { availableAtomic: v.available.toString() }),
    ...(v.maxAmount !== undefined && { maxAmount: v.maxAmount }),
    text: v.text,
    ...(v.limitNotice && { limit: v.limitNotice }),
    ...(v.problem && { problem: v.problem }),
    quoting: v.quoting,
    ...(quoted && {
      quote: {
        valueAtomic: quoted.value.toString(),
        netAtomic: quoted.net.toString(),
        feeAtomic: quoted.fee.toString(),
        protocolFeeAtomic: quoted.quote.withdrawalFee.toString(),
      },
    }),
    ...(refused && {
      quoteRefused: refused.fee === undefined ? {} : { feeAtomic: refused.fee.toString() },
    }),
    // A fee no rate earns back is no figure the bridge can carry.
    ...(v.payback !== undefined && Number.isFinite(v.payback) && { payback: v.payback }),
    slowPayback: v.slowPayback,
    ...(v.eta && { eta: { seconds: v.eta.seconds, remaining: v.eta.remaining } }),
    termsNeeded: v.termsNeeded,
    valid: v.valid,
  }
}

/** The account's one move flow at a time, and the slice of state it shows. */
export function openMoveFlows(deps: MoveFlowsDeps) {
  const current = memoryStore<OpenFlow | undefined>(undefined)
  const shown = memoryStore<MoveFlowState | undefined>(undefined)

  const viewOf = ({ flow, reads }: OpenFlow): MoveQuoteView<HoldingWords> => {
    const s = flow.state.get()
    const savings = reads.line.get()
    const { picked } = selectMoveLine(s, savings)
    const main = deps.balance.get()
    return selectMoveQuote(s, {
      savings,
      words: reads.words,
      vaultSwapTargets: reads.vaultSwapTargets.get(),
      wallet: { main: main ?? null, readThisSession: !!main },
      txAmountCap: capOf(reads.txAmountCap(reads.portal)),
      savingsCap: picked && capOf(reads.txAmountCap(picked.line.held.portal)),
      rules: MOVE_RULES,
    })
  }

  const inputsOf = (held: OpenFlow): MoveFlowInputs<HoldingWords> => ({
    view: viewOf(held),
    vaultSwapTargets: held.reads.vaultSwapTargets.get(),
    outcome: NO_OUTCOME,
    onClose: () => {},
  })

  const publish = (held: OpenFlow): MoveFlowState => {
    const s = held.flow.state.get()
    const flow: Omit<MoveFlowState, "flowId" | "revision"> = {
      step: s.step,
      amount: { text: s.amount.text, maxed: s.amount.maxed },
      view: shownView(viewOf(held)),
    }
    const json = JSON.stringify(flow)
    if (json !== held.shown) {
      held.revision += 1
      held.shown = json
    }
    const state = { flowId: held.flowId, revision: held.revision, ...flow }
    if (current.get() === held) shown.set(state)
    return state
  }

  /**
   * Follows the flow's inputs and the cap of the line it goes through, and holds the quote of what
   * it asks, as the web sheet's render does. Subscribing to a quote moves the flow at once.
   */
  const follow = (held: OpenFlow): (() => void) => {
    let capPortal: string | undefined
    let capOff = () => {}
    let quote: ReadonlyStore<undefined> | undefined
    let quoteOff = () => {}
    let syncing = false
    let again = false
    const sync = () => {
      if (syncing) {
        again = true
        return
      }
      syncing = true
      try {
        do {
          again = false
          const view = viewOf(held)
          const portal = view.line?.held.portal
          if (portal !== capPortal) {
            capOff()
            capPortal = portal
            capOff =
              portal === undefined ? () => {} : held.reads.txAmountCap(portal).subscribe(sync)
          }
          const asked = held.flow.quote(view.ask)
          if (asked !== quote) {
            quoteOff()
            quote = asked
            quoteOff = asked.subscribe(() => {})
          }
          if (!again) publish(held)
        } while (again)
      } finally {
        syncing = false
      }
    }
    const { reads } = held
    const offs = [
      held.flow.state,
      reads.line,
      reads.vaultSwapTargets,
      reads.txAmountCap(reads.portal),
      deps.balance,
    ].map((store) => store.subscribe(sync))
    sync()
    return () => {
      offs.forEach((off) => off())
      capOff()
      quoteOff()
    }
  }

  const opened = (flowId: string): OpenFlow => {
    const open = current.get()
    if (open?.flowId !== flowId)
      throw new WalletError("invariant", `no move flow ${flowId} is open`)
    return open
  }

  const drop = (open: OpenFlow) => {
    open.stop()
    open.flow.close()
  }

  const apply = (open: OpenFlow, event: MoveFlowEvent) => {
    const { flow } = open
    switch (event.type) {
      case "go":
        return flow.go(event.step)
      case "typed":
        return flow.typed(event.text)
      case "max":
        return flow.max()
      case "source": {
        const { holdingId } = event
        if (!viewOf(open).choices.some((row) => row.id === holdingId))
          throw new WalletError("invariant", `the move cannot go through ${holdingId}`)
        return flow.pickSource(holdingId)
      }
      case "destination": {
        const { holdingId } = event
        const into = viewOf(open).destinations
        if (holdingId !== undefined && !into.some(({ line }) => line.id === holdingId))
          throw new WalletError("invariant", `the move cannot switch into ${holdingId}`)
        return flow.pickDestination(holdingId)
      }
      case "terms":
        return flow.accept(event.accepted)
      default:
        // The bridge carries JSON: an event the flow has no case for is refused, never dropped.
        throw new WalletError("invariant", `no move event ${(event as { type: string }).type}`)
    }
  }

  return {
    flow: shown.readonly,

    open(entry: MoveEntry): { flowId: string } {
      const { moves: reads, withdrawals } = deps.account()
      const { linesRead, lines } = reads.line.get()
      if (linesRead !== "ready")
        throw new WalletError("invariant", "the Savings lines are not read")
      const { holdingId } = entry
      if (holdingId !== undefined && !lines.some(({ line }) => line.id === holdingId))
        throw new WalletError("invariant", `the account has no Savings line ${holdingId}`)
      let open: OpenFlow | undefined
      const flow = openMoveFlow(
        {
          initial: moveFlowInitial({
            direction: entry.direction,
            ...(holdingId !== undefined && { holdingId }),
          }),
          moveQuote: reads.quote,
          vaultSwapQuote: reads.vaultSwapQuote,
          moves: sendsNoMove("its send"),
          operationId: moveOperationId,
          seeded: (operationId) =>
            withdrawals.list.get().records.some((record) => record.operationId === operationId),
          isPasskeyCancelled,
          failureCodeOf,
          failed: () => {},
          reportError: () => {},
        },
        () => inputsOf(open!),
      )
      open = { flowId: crypto.randomUUID(), revision: 0, flow, reads, stop: () => {} }
      const previous = current.get()
      current.set(open)
      open.stop = follow(open)
      if (previous) drop(previous)
      return { flowId: open.flowId }
    },

    event(flowId: string, event: MoveFlowEvent): MoveFlowState {
      const open = opened(flowId)
      apply(open, event)
      return publish(open)
    },

    close(flowId: string): null {
      const open = current.get()
      if (open?.flowId !== flowId) return null
      current.set(undefined)
      shown.set(undefined)
      drop(open)
      return null
    },
  }
}

export type MoveFlows = ReturnType<typeof openMoveFlows>
