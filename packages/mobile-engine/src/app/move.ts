// The move flow on the page: front-core's Coordinator for a move between Main and Savings, moved by
// the app's events. It quotes a move, and `send` sends the one its review shows.
import type { HoldingWords } from "@obsidion/config-client"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { isPasskeyCancelled, WalletError } from "@obsidion/core/errors"
import {
  amountProblem,
  checkProtocolCeiling,
  failureCodeOf,
  floorToTypeable,
  isFlowCancelled,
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
  type Moves,
  type MoveQuoteView,
  type MoveQuotes,
  type MoveRules,
  type QueryEntry,
  type ReadonlyStore,
  type SavingsLine,
  type Service,
  type Store,
  type VaultSwapQuotes,
  type Withdrawals,
} from "@obsidion/front-core"
import { formatUnits, parseUnits } from "viem"
import type {
  EngineFailure,
  EngineRequests,
  MoveEntry,
  MoveFlowEvent,
  MoveFlowState,
  MoveView,
} from "../protocol"
import { sponsorshipFailure } from "./payments"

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
  /** The account's move commands, once its moves ports are built. */
  commands: Service<Pick<Moves, "add" | "withdraw" | "vaultSwap">>
}

/** What `moveSend` replies once the node has the burn. */
export type MoveSent = EngineRequests["moveSend"]["result"]

export interface MoveFlowsDeps {
  /**
   * The signed-in account's reads, the withdrawals a move's burn is seeded in, and whether the
   * app's passkey sheet is up for a signature.
   */
  account(): {
    moves: MoveReads
    withdrawals: Pick<Withdrawals, "list">
    prompting: ReadonlyStore<boolean>
  }
  /** Main's balance, once this launch reads it. */
  balance: ReadonlyStore<{ atomic: bigint } | undefined>
  /** How a failed send shows. */
  failure(error: unknown): EngineFailure
  /**
   * Refuses a send while another transaction runs, and refuses the next one until the release,
   * by when the send's burn runs as an operation or the send has ended.
   */
  claim(): () => void
  /** Moves the operations, the figure and the activity once a send ends. */
  settled(): void
}

/** The flow's send, from its `moveSend`. */
interface Sending {
  /** The passkey sheet has been up for it. */
  prompted: boolean
  sent?: MoveSent
  error?: unknown
  /** Its `submit` returned. */
  ended?: boolean
}

interface OpenFlow {
  flowId: string
  /** The revision last shown, and the flow it showed as JSON. */
  revision: number
  shown?: string
  flow: MoveFlow
  reads: MoveReads
  withdrawals: Pick<Withdrawals, "list">
  prompting: ReadonlyStore<boolean>
  failure: Store<EngineFailure | undefined>
  sending: Store<Sending | undefined>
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
    const failure = held.failure.get()
    const sending = held.sending.get()
    const beat =
      sending &&
      !sending.ended &&
      (sending.sent
        ? "sent"
        : held.prompting.get()
        ? "signing"
        : sending.prompted
        ? "proving"
        : "preparing")
    const flow: Omit<MoveFlowState, "flowId" | "revision"> = {
      step: s.step,
      amount: { text: s.amount.text, maxed: s.amount.maxed },
      ...(failure && { failure }),
      ...(beat && { beat }),
      ...(sending?.sent && { localId: sending.sent.localId }),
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
      held.failure,
      held.sending,
      held.prompting,
    ].map((store: ReadonlyStore<unknown>) => store.subscribe(sync))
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
      const { moves: reads, withdrawals, prompting } = deps.account()
      const { linesRead, lines } = reads.line.get()
      if (linesRead !== "ready")
        throw new WalletError("invariant", "the Savings lines are not read")
      const { holdingId } = entry
      if (holdingId !== undefined && !lines.some(({ line }) => line.id === holdingId))
        throw new WalletError("invariant", `the account has no Savings line ${holdingId}`)
      const failure = memoryStore<EngineFailure | undefined>(undefined)
      const sending = memoryStore<Sending | undefined>(undefined)
      /**
       * Keeps what a send threw for its reply: the Coordinator reports no changed quote or cancel. A
       * burn the ClaimFPC refused throws its proof's error, worded as a withdrawal's is.
       */
      const kept = <T>(run: Promise<T>): Promise<T> =>
        run.catch((thrown: unknown) => {
          const error = sponsorshipFailure(thrown)
          sending.update((was) => was && { ...was, error })
          throw error
        })
      let open: OpenFlow | undefined
      const flow = openMoveFlow(
        {
          initial: moveFlowInitial({
            direction: entry.direction,
            ...(holdingId !== undefined && { holdingId }),
          }),
          moveQuote: reads.quote,
          vaultSwapQuote: reads.vaultSwapQuote,
          async moves() {
            const commands = await kept(reads.commands.ready())
            return {
              add: (...args) => kept(commands.add(...args)),
              withdraw: (...args) => kept(commands.withdraw(...args)),
              vaultSwap: (...args) => kept(commands.vaultSwap(...args)),
            }
          },
          operationId: moveOperationId,
          seeded: (operationId) =>
            withdrawals.list.get().records.some((record) => record.operationId === operationId),
          isPasskeyCancelled,
          failureCodeOf,
          failed: () => {},
          reportError: (error) => failure.set(deps.failure(error)),
        },
        () => inputsOf(open!),
      )
      open = {
        flowId: crypto.randomUUID(),
        revision: 0,
        flow,
        reads,
        withdrawals,
        prompting,
        failure,
        sending,
        stop: () => {},
      }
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

    /**
     * Sends the review's move, replying once its burn's hash is saved. The flow's own `submit`
     * burns the quote the review shows.
     */
    send(flowId: string): Promise<MoveSent> {
      const open = opened(flowId)
      if (open.flow.state.get().step !== "confirm")
        throw new WalletError("invariant", "the flow is not on its review")
      const view = viewOf(open)
      if (!view.valid || view.termsNeeded || !view.quoted)
        throw new WalletError("invariant", "the flow's review can't be confirmed")
      const release = deps.claim()
      const { flow, withdrawals, prompting, failure, sending } = open
      failure.set(undefined)
      sending.set({ prompted: false })
      return new Promise((resolve, reject) => {
        let replied = false
        const reply = (sent: MoveSent) => {
          replied = true
          release()
          sending.update((was) => was && { ...was, sent })
          resolve(sent)
        }
        /** The burn's record once it holds its hash. */
        const sentOf = (): MoveSent | undefined => {
          const operationId = flow.state.get().running?.operationId
          if (operationId === undefined) return undefined
          const burn = withdrawals.list
            .get()
            .records.find((record) => record.operationId === operationId)
          return burn?.l2TxHash ? { localId: burn.localId, txHash: burn.l2TxHash } : undefined
        }
        const watch = () => {
          if (prompting.get()) sending.update((was) => was && { ...was, prompted: true })
          const sent = replied ? undefined : sentOf()
          if (sent) reply(sent)
        }
        const offs = [prompting.subscribe(watch), withdrawals.list.subscribe(watch)]
        void flow.submit().then(() => {
          offs.forEach((off) => off())
          sending.update((was) => was && { ...was, ended: true })
          deps.settled()
          if (replied) return
          const sent = sentOf()
          if (sent) return reply(sent)
          release()
          const { error } = sending.get() ?? {}
          // A cancel or a closed passkey sheet sent nothing.
          reject(
            error === undefined || isFlowCancelled(error) || failureCodeOf(error) === "aborted"
              ? new WalletError("aborted", "the move was cancelled")
              : error,
          )
        })
      })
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
