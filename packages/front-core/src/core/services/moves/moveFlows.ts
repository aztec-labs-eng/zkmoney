// A move is one burn to its rail's L1 target, whose route the relayer runs into the other bridge's
// portal. The move and its burn's withdrawal are seeded in one write.
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { MoveRail } from "@obsidion/core/oxide"
import type { HoldingAdapters, MoveQuote, SendQuote } from "@obsidion/sdk"
import { bytesToHex } from "viem"
import type { Address, Hex } from "viem"
import type { Database } from "../../../engine/database"
import { toFailure, WalletError } from "../../../engine/errors"
import type { SpotHolding } from "../../../engine/holdings"
import type { MoveStore } from "../../../engine/moves"
import type { MoveDirection, MoveRecord } from "../../../engine/moveTransition"
import { newWithdrawalLocalId } from "../../../engine/withdrawals"
import type { Withdrawals } from "../../../engine/withdrawals"
import { runWithdrawalBurn } from "../bridge/runWithdrawalBurn"
import type { WithdrawalRecord } from "../bridge/types"
import { readyHolding, readySpot } from "../holdings/listHoldings"
import type { ListedHolding, ReadyHolding } from "../holdings/listHoldings"
import type {
  BuiltMove,
  HoldingSend,
  MovesAccount,
  MoveRoute,
  MoveRoutes,
  SendOrder,
} from "./types"

export interface MovesDeps {
  listed: readonly ListedHolding[]
  /** What a holding's route resolves its conversion and terms through. */
  adapters: HoldingAdapters
  /** The port of each rail; undefined where the front binds none. */
  routesFor(rail: MoveRail): MoveRoutes | undefined
  account: MovesAccount
  /** The account's database, which holds both stores. */
  db: Database
  moves: MoveStore
  withdrawals: Withdrawals
  /** Answers whether a burn that threw may still land. */
  node: Pick<AztecNode, "getTxReceipt">
  /** A fresh id for the burn's operation. */
  operationId(): string
  /** Wakes the withdrawal tracker. */
  wake(): void
  now?: () => number
}

/** The port `holding`'s moves run on; a `WalletError` where the front binds none. */
export function routesOf(deps: Pick<MovesDeps, "routesFor">, holding: ReadyHolding): MoveRoutes {
  const routes = deps.routesFor(holding.rail)
  if (!routes) {
    throw new WalletError("holding.noRoute", `no port serves the ${holding.rail} rail`)
  }
  return routes
}

export interface HoldingMovePlan {
  holding: ReadyHolding
  route: MoveRoute
  direction: MoveDirection
  amount: bigint
  quote: MoveQuote
  move: BuiltMove
  nonce: Hex
  recipientCommitment: Hex
  scanFrom: bigint
  token: { symbol: string; decimals: number }
}

/** The bridge a move burns on: the base's moving in, the holding's moving out. */
const moveSource = (holding: ReadyHolding, direction: MoveDirection) =>
  ({ in: holding.base, out: holding.held }[direction])

/** Prices the move on L1 and builds its route, committed to this account's derived salts. */
export async function planHoldingMove(
  deps: Pick<MovesDeps, "listed" | "adapters" | "routesFor" | "account">,
  featureId: string,
  direction: MoveDirection,
  amount: bigint,
): Promise<HoldingMovePlan> {
  const { account } = deps
  const holding = readyHolding(deps.listed, featureId)
  const routes = routesOf(deps, holding)
  const route = await routes.read(holding, deps.adapters)
  const source = moveSource(holding, direction)
  const [quote, scanFrom, token] = await Promise.all([
    routes.quote(route, direction, amount),
    routes.head(),
    routes.token(source.underlying as Hex),
  ])
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce, holding.rail)
  const recipientCommitment = await routes.commitment(salts.recipient, account.address)
  const move = routes.build(
    route,
    {
      direction,
      minOut: quote.minOut,
      conversionMinOut: quote.conversionMinOut,
      recipientCommitment,
      from: account.address,
      amount,
      proverTip: quote.proverTip,
      relayerTip: quote.relayerTip,
      recovery: { salt: salts.recovery, account: account.recoveryAccount },
      nonce,
    },
    quote,
  )
  return {
    holding,
    route,
    direction,
    amount,
    quote,
    move,
    nonce,
    recipientCommitment,
    scanFrom,
    token,
  }
}

/** Seeds the move with its burn's withdrawal, then burns; resolves once the burn is on L2. */
export async function runMove(deps: MovesDeps, plan: HoldingMovePlan): Promise<MoveRecord> {
  const { account, moves } = deps
  const { holding, direction, amount, move } = plan
  const source = moveSource(holding, direction)
  const id = newWithdrawalLocalId()
  const operationId = deps.operationId()
  await runWithdrawalBurn({
    store: deps.withdrawals,
    node: deps.node,
    networkId: account.networkId,
    operationId,
    localId: id,
    record: {
      recipient: move.target,
      recipientProvenance: "saved-recipient",
      amount: amount.toString(),
      rawAmount: amount.toString(),
      relayerTip: plan.quote.relayerTip.toString(),
      tokenSymbol: plan.token.symbol,
      tokenDecimals: plan.token.decimals,
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        executor: move.executor,
      },
      phase: "submitting",
      startTime: (deps.now ?? Date.now)(),
    },
    seed: {
      db: deps.db,
      stage: async (_withdrawal, w) => {
        const built = await moves.apply(
          id,
          {
            type: "built",
            record: {
              id,
              featureId: holding.featureId,
              rail: holding.rail,
              ...(move.escrow ? { escrow: move.escrow } : {}),
              direction,
              amount,
              quote: plan.quote,
              route: {
                steps: move.calls.map((step) => step.call),
                payloadBytes: move.payloadBytes,
              },
              nonce: plan.nonce,
              recipientCommitment: plan.recipientCommitment,
              scanFrom: plan.scanFrom,
            },
          },
          w,
        )
        if (!built) throw new WalletError("invariant", `move ${id} exists`)
      },
      unstage: (_withdrawal, w) => moves.remove(id, w),
    },
    burn: (_withdrawal, onTxHash) =>
      account.burn(
        {
          operationId,
          source,
          amount,
          direction,
          kind: holding.kind,
          target: move.target,
          withdrawal: move.withdrawal,
        },
        onTxHash,
      ),
    isCancelled: () => false,
    failure: (error) => toFailure(error, "withdrawal.failed"),
    conflict: (txHash, _earlier, cause) =>
      new WalletError("tx.failed", `pending transaction ${txHash} spends these notes`, { cause }),
    wake: deps.wake,
  })
  const record = await moves.get(id)
  if (!record) throw new WalletError("invariant", `move ${id} was not saved`)
  return record
}

/** A spot holding, `featureId`'s, sent as `order` asks. */
async function planSend(
  deps: Pick<MovesDeps, "listed" | "adapters" | "routesFor">,
  featureId: string,
  order: SendOrder,
): Promise<{
  holding: ReadyHolding & SpotHolding
  routes: MoveRoutes
  route: MoveRoute
  send: HoldingSend
}> {
  const holding = readySpot(deps.listed, featureId)
  const routes = routesOf(deps, holding)
  const as = order.as ? readySpot(deps.listed, order.as) : holding
  if (order.native && !(await routes.wrapsNative(as))) {
    throw new WalletError("holding.notNative", as.featureId)
  }
  const route = await routes.read(holding, deps.adapters)
  return {
    holding,
    routes,
    route,
    send: { recipient: order.recipient, as, native: !!order.native },
  }
}

/** What {@link runHoldingSend} tips and pays. */
export async function quoteHoldingSend(
  deps: Pick<MovesDeps, "listed" | "adapters" | "routesFor">,
  featureId: string,
  order: SendOrder,
): Promise<SendQuote> {
  const { holding, routes, route, send } = await planSend(deps, featureId, order)
  return routes.quoteSend(route, holding, send, order.amount)
}

/** Burns `order.amount` of a spot holding, paid to `order.recipient` on L1. */
export async function runHoldingSend(
  deps: MovesDeps,
  featureId: string,
  order: SendOrder,
): Promise<WithdrawalRecord> {
  const { account } = deps
  const { amount } = order
  const { holding, routes, route, send } = await planSend(deps, featureId, order)
  const recipient = send.recipient
  const [quote, token] = await Promise.all([
    routes.quoteSend(route, holding, send, amount),
    routes.token(holding.held.underlying as Hex),
  ])
  const { relayerTip } = quote
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce, holding.rail)
  const move = routes.buildSend(route, send, quote, {
    from: account.address,
    amount,
    proverTip: 0n,
    relayerTip,
    recovery: { salt: salts.recovery, account: account.recoveryAccount },
    nonce,
  })
  const source = holding.held
  const id = newWithdrawalLocalId()
  const operationId = deps.operationId()
  await runWithdrawalBurn({
    store: deps.withdrawals,
    node: deps.node,
    networkId: account.networkId,
    operationId,
    localId: id,
    record: {
      recipient,
      recipientProvenance: "saved-recipient",
      amount: amount.toString(),
      rawAmount: amount.toString(),
      relayerTip: relayerTip.toString(),
      tokenSymbol: holding.display?.symbol ?? token.symbol,
      tokenDecimals: token.decimals,
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        executor: move.executor,
      },
      phase: "submitting",
      startTime: (deps.now ?? Date.now)(),
    },
    burn: (_withdrawal, onTxHash) =>
      account.burn(
        {
          operationId,
          source,
          amount,
          direction: "out",
          kind: "spot",
          target: move.target,
          withdrawal: move.withdrawal,
        },
        onTxHash,
      ),
    isCancelled: () => false,
    failure: (error) => toFailure(error, "withdrawal.failed"),
    conflict: (txHash, _earlier, cause) =>
      new WalletError("tx.failed", `pending transaction ${txHash} spends these notes`, { cause }),
    wake: deps.wake,
  })
  const record = await deps.withdrawals.get(id)
  if (!record) throw new WalletError("invariant", `withdrawal ${id} was not saved`)
  return record
}

/** Whether this account can take `move`'s funds back: its rail's port recovers, and the front signs. */
export const canRecoverMove = (
  deps: Pick<MovesDeps, "routesFor" | "account">,
  move: Pick<MoveRecord, "rail">,
): boolean => !!deps.routesFor(move.rail ?? "executor")?.recover && !!deps.account.recovery

/**
 * Sends the move's funds back to `to`, signed by the recovery account, and settles the move as
 * recovered once the call is mined.
 */
export async function recoverMove(
  deps: Pick<MovesDeps, "listed" | "adapters" | "routesFor" | "account" | "moves">,
  featureId: string,
  id: string,
  to: Address,
  /** Orders the record's write with the passes; signing and sending wait on the user outside it. */
  exclusive: <T>(work: () => Promise<T>) => Promise<T> = (work) => work(),
): Promise<Hex> {
  const { account, moves } = deps
  const holding = readyHolding(deps.listed, featureId)
  const routes = routesOf(deps, holding)
  const move = await moves.get(id)
  if (!move || move.featureId !== featureId) {
    throw new WalletError("move.noRecovery", `${featureId} has no move ${id}`)
  }
  if (!routes.recover || !account.recovery) {
    throw new WalletError("move.noRecovery", `the ${holding.rail} rail has no recovery`)
  }
  if (move.phase !== "burning" && move.phase !== "burned") {
    throw new WalletError("move.noRecovery", `${id} is ${move.phase}`)
  }
  const route = await routes.read(holding, deps.adapters)
  const salts = account.salts(move.nonce, holding.rail)
  const keys = { salts, account: account.recoveryAccount, sign: account.recovery.sign }
  const txHash = await account.recovery.send(await routes.recover(route, move, keys, to), to)
  // A settle pass may have applied the same recovery from its event; the second write is a no-op.
  await exclusive(() => moves.apply(id, { type: "recovered", txHash, to }))
  return txHash
}
