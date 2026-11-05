// A vault move is one burn to the deployment's `MultiStepExecutor`, whose route the relayer runs
// into the other bridge's portal. The move and its burn's withdrawal are seeded in one write.
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { SendQuote, VaultConversions, VaultMove } from "@obsidion/sdk"
import { bytesToHex } from "viem"
import type { Hex } from "viem"
import type { Database } from "../../../engine/database"
import { toFailure, WalletError } from "../../../engine/errors"
import type { PositionMoves } from "../../../engine/positionMoves"
import type { PositionDirection, PositionMoveRecord } from "../../../engine/positionMoveTransition"
import { newWithdrawalLocalId } from "../../../engine/withdrawals"
import type { Withdrawals } from "../../../engine/withdrawals"
import { runWithdrawalBurn } from "../bridge/runWithdrawalBurn"
import type { WithdrawalRecord } from "../bridge/types"
import { readyPosition } from "./listPositions"
import type { ListedPosition, VaultPosition } from "./listPositions"
import type {
  PositionQuote,
  PositionsAccount,
  PositionSend,
  SendTo,
  VaultRoute,
  VaultRoutes,
} from "./types"

export interface PositionsDeps {
  listed: readonly ListedPosition[]
  /** The conversions a position's vault route resolves through. */
  conversions: VaultConversions
  routes: VaultRoutes
  account: PositionsAccount
  /** The account's database, which holds both stores. */
  db: Database
  moves: PositionMoves
  withdrawals: Withdrawals
  /** Answers whether a burn that threw may still land. */
  node: Pick<AztecNode, "getTxReceipt">
  /** A fresh id for the burn's operation. */
  operationId(): string
  /** Wakes the withdrawal tracker. */
  wake(): void
  now?: () => number
}

export interface PositionMovePlan {
  position: VaultPosition
  route: VaultRoute
  direction: PositionDirection
  amount: bigint
  quote: PositionQuote
  move: VaultMove
  nonce: Hex
  recipientCommitment: Hex
  scanFrom: bigint
  token: { symbol: string; decimals: number }
}

/** The bridge a move burns on: Main's moving in, the position's moving out. */
const moveSource = (position: VaultPosition, direction: PositionDirection) =>
  ({ in: position.main, out: position.position }[direction])

/** Prices the move on L1 and builds its route, committed to this account's derived salts. */
export async function buildPositionMove(
  deps: Pick<PositionsDeps, "listed" | "conversions" | "routes" | "account">,
  featureId: string,
  direction: PositionDirection,
  amount: bigint,
): Promise<PositionMovePlan> {
  const { routes, account } = deps
  const position = readyPosition(deps.listed, featureId)
  const route = await routes.read(position, deps.conversions)
  const source = moveSource(position, direction)
  const [quote, scanFrom, token] = await Promise.all([
    routes.quote(route, direction, amount),
    routes.head(),
    routes.token(source.underlying as Hex),
  ])
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce)
  const recipientCommitment = await routes.commitment(salts.recipient, account.address)
  const move = routes.build(route, {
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
  })
  return {
    position,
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
export async function runPositionMove(
  deps: PositionsDeps,
  plan: PositionMovePlan,
): Promise<PositionMoveRecord> {
  const { account, moves } = deps
  const { position, direction, amount, move } = plan
  const source = moveSource(position, direction)
  const executor = plan.route.deployment.executor
  const id = newWithdrawalLocalId()
  const operationId = deps.operationId()
  await runWithdrawalBurn({
    store: deps.withdrawals,
    node: deps.node,
    networkId: account.networkId,
    operationId,
    localId: id,
    record: {
      recipient: executor,
      recipientProvenance: "saved-recipient",
      amount: amount.toString(),
      rawAmount: amount.toString(),
      relayerTip: plan.quote.relayerTip.toString(),
      tokenSymbol: plan.token.symbol,
      tokenDecimals: plan.token.decimals,
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        executor,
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
              featureId: position.featureId,
              direction,
              amount,
              quote: plan.quote,
              route: {
                steps: move.calls.map((step) => step.call),
                payloadBytes: move.operation.userPayload.length,
              },
              nonce: plan.nonce,
              recipientCommitment: plan.recipientCommitment,
              scanFrom: plan.scanFrom,
            },
          },
          w,
        )
        if (!built) throw new WalletError("invariant", `position move ${id} exists`)
      },
    },
    burn: (_withdrawal, onTxHash) =>
      account.burn(
        {
          operationId,
          source,
          amount,
          multiStep: { feature: position.executor, operation: move.operation },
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
  if (!record) throw new WalletError("invariant", `position move ${id} was not saved`)
  return record
}

/** A token position, `featureId`'s, sent as `to` asks. */
async function planSend(
  deps: Pick<PositionsDeps, "listed" | "conversions" | "routes">,
  featureId: string,
  to: SendTo,
): Promise<{ position: VaultPosition; route: VaultRoute; send: PositionSend }> {
  const position = readyPosition(deps.listed, featureId)
  const as = to.as ? readyPosition(deps.listed, to.as) : position
  if (position.kind !== "token" || as.kind !== "token") {
    throw new WalletError("position.noRoute", `${featureId} sends as a token position only`)
  }
  if (to.native && !(await deps.routes.wrapsNative(as))) {
    throw new WalletError("position.notNative", as.featureId)
  }
  const route = await deps.routes.read(position, deps.conversions)
  return { position, route, send: { recipient: to.recipient, as, native: !!to.native } }
}

/** What {@link runPositionSend} tips and pays. */
export async function quotePositionSend(
  deps: Pick<PositionsDeps, "listed" | "conversions" | "routes">,
  featureId: string,
  amount: bigint,
  to: SendTo,
): Promise<SendQuote> {
  const { position, route, send } = await planSend(deps, featureId, to)
  return deps.routes.quoteSend(route, position, send, amount)
}

/** Burns `amount` of a token position, paid to `to.recipient` on L1. */
export async function runPositionSend(
  deps: PositionsDeps,
  featureId: string,
  amount: bigint,
  to: SendTo,
): Promise<WithdrawalRecord> {
  const { routes, account } = deps
  const { position, route, send } = await planSend(deps, featureId, to)
  const recipient = send.recipient
  const [quote, token] = await Promise.all([
    routes.quoteSend(route, position, send, amount),
    routes.token(position.position.underlying as Hex),
  ])
  const { relayerTip } = quote
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce)
  const move = routes.buildSend(route, send, quote, {
    from: account.address,
    amount,
    proverTip: 0n,
    relayerTip,
    recovery: { salt: salts.recovery, account: account.recoveryAccount },
    nonce,
  })
  const source = position.position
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
      tokenSymbol: position.display?.symbol ?? token.symbol,
      tokenDecimals: token.decimals,
      deployment: {
        portal: source.portal as Hex,
        l2Token: source.l2Token,
        executor: route.deployment.executor,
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
          multiStep: { feature: position.executor, operation: move.operation, payee: recipient },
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
