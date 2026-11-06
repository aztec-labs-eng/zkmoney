import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
} from "@oxide/l1-contracts/multi_step/index.js"
import type {
  AnyStep,
  CompiledRoute,
  LaneBuilder,
  MultiStepPayload,
  Step,
} from "@oxide/l1-contracts/multi_step/index.js"
import { buildMultiStepWithdrawal } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import type { MultiStepFee } from "@oxide/oxide-client/executors/multi_step_withdrawal.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { recoveryChunkCount } from "@oxide/oxide-client/submitted_withdrawal.js"
import { WalletError } from "@obsidion/core/errors"
import { zeroHash } from "viem"
import type { Address, Hex } from "viem"
import { MAX_WITHDRAWAL_RECOVERY_CHUNKS } from "../../feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"

/** `in`: the base's token into the holding. `out`: the holding's token back to its base. */
export type MoveDirection = "in" | "out"

export interface MoveRouteArgs {
  direction: MoveDirection
  /** The least the terms step may return: the held token moving in, its asset moving out. */
  minOut: bigint
  /** The least the conversion may return: the held asset moving in, the base's token moving out. */
  conversionMinOut: bigint
  /** Opens to the account that claims the deposit at the destination portal. */
  recipientCommitment: Hex
}

/** A bridge end of a move: its portal and the token it holds. */
export interface MoveEnd {
  portal: Address
  token: Address
}

/** The bridge a move withdraws from and the one it deposits into. */
export function moveEnds(
  deployment: Pick<HoldingDeployment, "base" | "held">,
  direction: MoveDirection,
): { source: MoveEnd; destination: MoveEnd } {
  const { base } = deployment
  const held = { portal: deployment.held.portal, token: deployment.held.token }
  return {
    in: { source: base, destination: held },
    out: { source: held, destination: base },
  }[direction]
}

/** One call of a route: the adapter it runs on and the adapter function. */
export interface MoveStep {
  target: Address
  call: string
}

export interface CompiledMove {
  route: CompiledRoute
  /** Its calls, in order. */
  calls: MoveStep[]
}

/**
 * The route of a move: everything the executor keeps after the relayer tip, in one lane, converted
 * and run through the terms step into the destination portal. Throws as oxide's builders do, on a
 * step that takes the wrong token or an unbounded terms step.
 */
export function compileMove(
  { deployment, conversion, terms }: HoldingRoute,
  args: MoveRouteArgs,
): CompiledMove {
  const { portalDeposit } = adapters({
    chainId: deployment.chainId,
    configs: { portalDeposit: { address: deployment.portalDepositAdapter } },
  })
  const { direction, minOut, conversionMinOut, recipientCommitment } = args
  const { source, destination } = moveEnds(deployment, direction)
  const steps = {
    in: () => [...conversion.steps("in", conversionMinOut), ...terms.steps("in", minOut)],
    out: () => [...terms.steps("out", minOut), ...conversion.steps("out", conversionMinOut)],
  }[direction]()
  const end = portalDeposit.deposit({
    portal: { address: destination.portal, asset: destination.token },
    recipientCommitment,
  })
  const route = withdrawalRoute({ token: source.token }).remainder((lane) =>
    steps.reduce((built: LaneBuilder, step: Step) => built.step(step), lane).end(end),
  )
  const calls = [...steps, end].map((step: AnyStep) => ({ target: step.adapter, call: step.fn }))
  return { route, calls }
}

/** The recovery chunks a move's withdrawal may take: what the sponsored `withdraw` is budgeted at. */
export const MOVE_RECOVERY_CHUNKS = MAX_WITHDRAWAL_RECOVERY_CHUNKS

/** The base's bridge charges no fee on a move. */
export const MOVE_FEE: MultiStepFee = { amount: 0n, beneficiary: EthAddress.ZERO }

export interface MoveArgs extends MoveRouteArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** In the withdrawn token. */
  relayerTip: bigint
  /** Who may take the move back with `MultiStepExecutor.recover` while its route reverts. */
  recovery: { salt: Fr; account: Address }
  /** The move's claim and recovery secrets derive from it; the burn's recovery data carries it. */
  nonce: Hex
}

export interface BuiltMove {
  /** Pays the deployment's `MultiStepExecutor`. */
  operation: WithdrawOperation
  payload: MultiStepPayload
  calls: MoveStep[]
}

/**
 * The withdrawal of a move. Throws when the tips leave the route nothing, and `move.routeTooLong`
 * when its recovery data takes more than {@link MOVE_RECOVERY_CHUNKS}.
 */
export function buildMove(route: HoldingRoute, args: MoveArgs): BuiltMove {
  return buildRouteWithdrawal(route.deployment, compileMove(route, args), args)
}

/** The withdrawal that pays the executor to run `route`, under a move's tips and recovery. */
export function buildRouteWithdrawal(
  deployment: Pick<HoldingDeployment, "executor">,
  { route, calls }: CompiledMove,
  args: Omit<MoveArgs, keyof MoveRouteArgs>,
): BuiltMove {
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    fee: MOVE_FEE,
    compiledRoute: route,
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    maxRecoveryChunks: Number.POSITIVE_INFINITY,
    recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
  })
  const chunks = recoveryChunkCount(operation)
  if (chunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the route's recovery data takes ${chunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  return { operation, payload: decodeMultiStepPayload(operation.userPayload), calls }
}

/** Every field of a move is fixed-width, so any amounts and secrets size its recovery data. */
const SIZING_MOVE = {
  from: AztecAddress.ZERO,
  amount: 1n,
  proverTip: 0n,
  relayerTip: 0n,
  minOut: 1n,
  conversionMinOut: 1n,
  recipientCommitment: zeroHash,
  recovery: { salt: Fr.ZERO, account: "0x0000000000000000000000000000000000000001" },
  nonce: zeroHash,
} as const satisfies Omit<MoveArgs, "direction">

/** Throws `move.routeTooLong` when a move in `direction` cannot fit its recovery data. */
export function assertMoveFits(route: HoldingRoute, direction: MoveDirection): void {
  buildMove(route, { ...SIZING_MOVE, direction })
}
