import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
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
import type { Address, Hex } from "viem"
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
  const steps = {
    in: () => [...conversion.steps("in", conversionMinOut), erc4626.deposit({ vault, minOut })],
    out: () => [erc4626.redeem({ vault, minOut }), ...conversion.steps("out", conversionMinOut)],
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

/**
 * The recovery chunks a move's withdrawal may take. Its route alone takes four, over a plain
 * withdrawal's two; the nonce's memo fits in the fourth.
 */
export const VAULT_MOVE_RECOVERY_CHUNKS = 4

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
 * The withdrawal of a move. Throws when the tips leave the route nothing, or when its recovery data
 * takes more than {@link VAULT_MOVE_RECOVERY_CHUNKS}.
 */
export function buildVaultMove(
  deployment: VaultRouteDeployment,
  conversion: BoundConversion,
  args: VaultMoveArgs,
): VaultMove {
  const { route, calls } = vaultMoveRoute(deployment, conversion, args)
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
    maxRecoveryChunks: VAULT_MOVE_RECOVERY_CHUNKS,
    recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: args.nonce } }),
  })
  return { operation, payload: decodeMultiStepPayload(operation.userPayload), calls }
}
