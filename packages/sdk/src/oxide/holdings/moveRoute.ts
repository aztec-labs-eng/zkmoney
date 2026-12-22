import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  adapters,
  decodeMultiStepPayload,
  withdrawalRoute,
} from "@obsidion/l1-contracts/multi_step/index.js"
import type {
  CompiledRoute,
  LaneBuilder,
  MultiStepPayload,
  Step,
} from "@obsidion/l1-contracts/multi_step/index.js"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import type { FeePoolCut } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { zeroHash } from "viem"
import type { Address, Hex } from "viem"
import { MAX_WITHDRAWAL_RECOVERY_CHUNKS } from "../../feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import { withdrawalRecoveryChunks } from "../withdrawal/plainWithdrawal.js"
import type { MoveDirection } from "./conversion.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"

export interface MoveRouteArgs {
  direction: MoveDirection
  minOut: bigint
  conversionMinOut: bigint
  recipientCommitment: Hex
}

export interface MoveEnd {
  portal: Address
  token: Address
}

export function moveEnds(
  deployment: Pick<HoldingDeployment, "base" | "held">,
  direction: MoveDirection,
): { source: MoveEnd; destination: MoveEnd } {
  const { base } = deployment
  const held = { portal: deployment.held.portal, token: deployment.held.token }
  return direction === "in"
    ? { source: base, destination: held }
    : { source: held, destination: base }
}

export interface MoveStep {
  target: Address
  call: string
}

export interface CompiledMove {
  route: CompiledRoute
  calls: MoveStep[]
}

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
  const steps =
    direction === "in"
      ? [...conversion.steps("in", conversionMinOut), ...terms.steps("in", minOut)]
      : [...terms.steps("out", minOut), ...conversion.steps("out", conversionMinOut)]
  const end = portalDeposit.deposit({
    portal: { address: destination.portal, asset: destination.token },
    recipientCommitment,
  })
  const route = withdrawalRoute({ token: source.token }).remainder((lane) =>
    steps.reduce((built: LaneBuilder, step: Step) => built.step(step), lane).end(end),
  )
  const calls = [...steps, end].map((step) => ({ target: step.adapter, call: step.fn }))
  return { route, calls }
}

export const MOVE_RECOVERY_CHUNKS = MAX_WITHDRAWAL_RECOVERY_CHUNKS

export const MOVE_FEE_POOL_CUT: FeePoolCut = { amount: 0n, beneficiary: EthAddress.ZERO }

export interface MoveArgs extends MoveRouteArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  recovery: { salt: Fr; account: Address }
  recoveryMemo: Buffer
}

export interface BuiltMove {
  operation: WithdrawOperation
  payload: MultiStepPayload
  calls: MoveStep[]
  recoveryChunks: number
}

export function buildMove(route: HoldingRoute, args: MoveArgs): BuiltMove {
  return routeWithdrawal(route.deployment.executor, compileMove(route, args), args)
}

export function routeWithdrawal(
  executor: string,
  { route: compiled, calls }: CompiledMove,
  args: Omit<MoveArgs, keyof MoveRouteArgs>,
): BuiltMove {
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(executor),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    feePoolCut: MOVE_FEE_POOL_CUT,
    compiledRoute: compiled,
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    recoveryMemo: args.recoveryMemo,
  })
  const recoveryChunks = withdrawalRecoveryChunks(operation)
  if (recoveryChunks > MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "move.routeTooLong",
      `the route's recovery data takes ${recoveryChunks} chunks, over ${MOVE_RECOVERY_CHUNKS}`,
    )
  }
  const payload = decodeMultiStepPayload(operation.userPayload)
  return { operation, payload, calls, recoveryChunks }
}

export const SIZING_MOVE = {
  from: AztecAddress.ZERO,
  amount: 1n,
  proverTip: 0n,
  relayerTip: 0n,
  minOut: 1n,
  conversionMinOut: 1n,
  recipientCommitment: zeroHash,
  recovery: { salt: Fr.ZERO, account: "0x0000000000000000000000000000000000000001" },
} as const

export function assertMoveFits(
  route: HoldingRoute,
  direction: MoveDirection,
  recoveryMemo: Buffer,
): void {
  buildMove(route, { ...SIZING_MOVE, direction, recoveryMemo })
}
