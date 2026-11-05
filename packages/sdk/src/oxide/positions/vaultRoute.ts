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
import { zeroHash, type Address, type Hex } from "viem"
import { MAX_WITHDRAWAL_RECOVERY_CHUNKS } from "../../feePaymentMethod/claimFpc/gas/claimFpcGasModel.js"
import { encodeWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"
import type { BoundConversion } from "./vaultConversion.js"
import type { VaultRouteDeployment } from "./vaultDeployment.js"

/** `in`: Main's token into the vault's position. `out`: the position's shares back to Main. */
export type VaultMoveDirection = "in" | "out"

export interface VaultMoveRouteArgs {
  direction: VaultMoveDirection
  /** The least the vault step may return: shares moving in, its asset moving out. */
  minOut: bigint
  /** The least the conversion may return: the vault's asset moving in, Main's token moving out. */
  conversionMinOut: bigint
  /** Opens to the account that claims the deposit at the destination portal. */
  recipientCommitment: Hex
}

/** A bridge end of a move: its portal and the token it holds. */
export interface VaultMoveEnd {
  portal: Address
  token: Address
}

/** The bridge a move withdraws from and the one it deposits into. */
export function vaultMoveEnds(
  deployment: VaultRouteDeployment,
  direction: VaultMoveDirection,
): { source: VaultMoveEnd; destination: VaultMoveEnd } {
  const { main } = deployment
  const position = { portal: deployment.position.portal, token: deployment.vault.address }
  return {
    in: { source: main, destination: position },
    out: { source: position, destination: main },
  }[direction]
}

/** One call of a route: the adapter it runs on and the adapter function. */
export interface VaultMoveStep {
  target: Address
  call: string
}

export interface VaultMoveRoute {
  route: CompiledRoute
  /** Its calls, in order. */
  calls: VaultMoveStep[]
}

/**
 * The route of a move: everything the executor keeps after the relayer tip, in one lane, converted
 * and run through the vault into the destination portal. Throws as oxide's builders do, on a step
 * that takes the wrong token or an unbounded vault step.
 */
export function vaultMoveRoute(
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  args: VaultMoveRouteArgs,
): VaultMoveRoute {
  const { erc4626, portalDeposit } = adapters({
    chainId: deployment.chainId,
    configs: {
      erc4626: { address: deployment.erc4626Adapter },
      portalDeposit: { address: deployment.portalDepositAdapter },
    },
  })
  const { direction, minOut, conversionMinOut, recipientCommitment } = args
  const vault = { asset: deployment.vault.asset, share: deployment.vault.address }
  const { source, destination } = vaultMoveEnds(deployment, direction)
  const isVault = deployment.kind === "vault"
  const steps = {
    in: () => [
      ...conversion.steps("in", conversionMinOut),
      ...(isVault ? [erc4626.deposit({ vault, minOut })] : []),
    ],
    out: () => [
      ...(isVault ? [erc4626.redeem({ vault, minOut })] : []),
      ...conversion.steps("out", conversionMinOut),
    ],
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
export const VAULT_MOVE_RECOVERY_CHUNKS = MAX_WITHDRAWAL_RECOVERY_CHUNKS

/** Main charges no fee on a move. */
export const VAULT_MOVE_FEE: MultiStepFee = { amount: 0n, beneficiary: EthAddress.ZERO }

export interface VaultMoveArgs extends VaultMoveRouteArgs {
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

export interface VaultMove {
  /** Pays the deployment's `MultiStepExecutor`. */
  operation: WithdrawOperation
  payload: MultiStepPayload
  calls: VaultMoveStep[]
}

/**
 * The withdrawal of a move. Throws when the tips leave the route nothing, and `position.routeTooLong`
 * when its recovery data takes more than {@link VAULT_MOVE_RECOVERY_CHUNKS}.
 */
export function buildVaultMove(
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  args: VaultMoveArgs,
): VaultMove {
  return buildRouteWithdrawal(deployment, vaultMoveRoute(deployment, conversion, args), args)
}

/** The withdrawal that pays the executor to run `route`, under a move's tips and recovery. */
export function buildRouteWithdrawal(
  deployment: Pick<VaultRouteDeployment, "executor">,
  { route, calls }: VaultMoveRoute,
  args: Omit<VaultMoveArgs, keyof VaultMoveRouteArgs>,
): VaultMove {
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(deployment.executor),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: args.relayerTip,
    fee: VAULT_MOVE_FEE,
    compiledRoute: route,
    recoveryAccount: EthAddress.fromString(args.recovery.account),
    recoverySalt: args.recovery.salt,
    maxRecoveryChunks: Number.POSITIVE_INFINITY,
    recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
  })
  const chunks = recoveryChunkCount(operation)
  if (chunks > VAULT_MOVE_RECOVERY_CHUNKS) {
    throw new WalletError(
      "position.routeTooLong",
      `the route's recovery data takes ${chunks} chunks, over ${VAULT_MOVE_RECOVERY_CHUNKS}`,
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
} as const satisfies Omit<VaultMoveArgs, "direction">

/** Throws `position.routeTooLong` when a move in `direction` cannot fit its recovery data. */
export function assertVaultMoveFits(
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  direction: VaultMoveDirection,
): void {
  buildVaultMove(deployment, conversion, { ...SIZING_MOVE, direction })
}
