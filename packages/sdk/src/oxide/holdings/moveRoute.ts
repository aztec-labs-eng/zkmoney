import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import { MAINNET_CHAIN_ID, MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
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
import { MAINNET_STEAKUSDC, MAINNET_SUSDS } from "@obsidion/l1-contracts/relay_gas.js"
import type { MeasuredRelease } from "@obsidion/l1-contracts/relay_gas.js"
import { buildMultiStepWithdrawal } from "@obsidion/app-client/executors/multi_step_withdrawal.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { isAddressEqual, zeroHash } from "viem"
import type { Address, Hex } from "viem"
import { withdrawalRecoveryChunks } from "../withdrawal/walletWithdrawals.js"
import type { MoveDirection } from "./conversion.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"

export interface MoveRouteArgs {
  direction: MoveDirection
  /** The least the terms step may return: shares moving in, the vault's asset moving out. */
  minOut: bigint
  /** The least the conversion may return: the vault's asset moving in, the base's token moving out. */
  conversionMinOut: bigint
  /** Opens to the account that claims the deposit at the destination portal. */
  recipientCommitment: Hex
}

/** A bridge end of a move: its portal, the token it holds and the fee jar its burns pay. */
export interface MoveEnd {
  portal: Address
  token: Address
  feeJar?: Address
}

/** The bridge a move withdraws from and the one it deposits into. */
export function moveEnds(
  deployment: Pick<HoldingDeployment, "base" | "held">,
  direction: MoveDirection,
): { source: MoveEnd; destination: MoveEnd } {
  const { base } = deployment
  const { portal, token, feeJar } = deployment.held
  const held = { portal, token, feeJar }
  return direction === "in"
    ? { source: base, destination: held }
    : { source: held, destination: base }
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
 * A move's route: everything the executor keeps after the fee, in one lane, converted and run
 * through the terms step into the destination portal. Throws as oxide's builders do, on a step that
 * takes the wrong token or an unbounded terms step.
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

/**
 * The most recovery chunks a route's withdrawal may take. A vault move takes up to five, and a swap
 * from a USDC vault into a USDS vault seven.
 */
export const MOVE_RECOVERY_CHUNKS = 7

export interface MoveArgs extends MoveRouteArgs {
  from: AztecAddress
  amount: bigint
  proverTip: bigint
  /** What the fee jar takes, in the withdrawn token. */
  fee: bigint
  /** Who may take the move back with `MultiStepExecutor.recover` while its route reverts. */
  recovery: { salt: Fr; account: Address }
  /** What a fresh device rebuilds the move from; carried in the burn's recovery data. */
  recoveryMemo: Buffer
}

export interface BuiltMove {
  /** Pays the deployment's `MultiStepExecutor`. */
  operation: WithdrawOperation
  payload: MultiStepPayload
  calls: MoveStep[]
  /** The recovery chunks the burn emits. */
  recoveryChunks: number
  /** The release the route's gas was measured as; a route without a measurement takes the cap. */
  measured: MeasuredRelease | undefined
}

/** A measured route: the release its gas was measured as, and the calls the measurement ran. */
export interface MeasuredRoute {
  release: MeasuredRelease
  calls: readonly string[]
}

/** The measured moves between mainnet DAI and a vault, by the vault's shares: in, and back out. */
const MEASURED_MOVES: readonly (readonly [Address, Record<MoveDirection, MeasuredRoute>])[] = [
  [
    MAINNET_SUSDS,
    {
      in: { release: "SAVINGS_ENTRY", calls: ["daiToUsds", "erc4626Deposit", "portalDeposit"] },
      out: { release: "SAVINGS_EXIT", calls: ["erc4626Redeem", "usdsToDai", "portalDeposit"] },
    },
  ],
  [
    MAINNET_STEAKUSDC,
    {
      in: { release: "STEAKUSDC_ENTRY", calls: ["psmBuyGem", "erc4626Deposit", "portalDeposit"] },
      out: {
        release: "STEAKUSDC_EXIT",
        calls: ["erc4626Redeem", "uniswapV3ExactIn", "portalDeposit"],
      },
    },
  ],
]

/** Whether a bridge holds mainnet DAI, the base every measured move and swap runs over. */
export const holdsMainnetDai = ({ token }: Pick<MoveEnd, "token">): boolean =>
  isAddressEqual(token, MAINNET_DAI.toString() as Address)

/** `measured`'s release when `calls` are exactly the calls it ran: one call off has none. */
export const releaseOf = (
  measured: MeasuredRoute | undefined,
  calls: MoveStep[],
): MeasuredRelease | undefined =>
  measured &&
  calls.length === measured.calls.length &&
  calls.every((step, i) => step.call === measured.calls[i])
    ? measured.release
    : undefined

/**
 * The measured release `calls` run as, when they move mainnet DAI into a measured vault or out. On
 * any other chain the vaults are stand-ins, and their moves take the limits of Sky's.
 */
function measuredMove(
  { chainId, base, held }: Pick<HoldingDeployment, "chainId" | "base" | "held">,
  direction: MoveDirection,
  calls: MoveStep[],
): MeasuredRelease | undefined {
  const vault = MEASURED_MOVES.find(([shares]) => isAddressEqual(shares, held.token))?.[1]
  const measured = holdsMainnetDai(base) ? releaseOf(vault?.[direction], calls) : undefined
  if (measured !== undefined || chainId === MAINNET_CHAIN_ID) return measured
  return direction === "in" ? "SAVINGS_ENTRY" : "SAVINGS_EXIT"
}

/**
 * The withdrawal of a move, which pays `fee` to the source bridge's fee jar. Throws
 * `config.invalid` for a deployment without a fee jar, as oxide's builder does when the prover tip
 * and the fee leave the route nothing, and `move.routeTooLong` when its recovery data takes more
 * than {@link MOVE_RECOVERY_CHUNKS}.
 */
export function buildMove(route: HoldingRoute, args: MoveArgs): BuiltMove {
  const { deployment } = route
  const compiled = compileMove(route, args)
  const { source } = moveEnds(deployment, args.direction)
  return {
    ...routeWithdrawal(deployment.executor, source, compiled, args),
    measured: measuredMove(deployment, args.direction, compiled.calls),
  }
}

/** The fee jar `source`'s burns pay. Throws `config.invalid` for a deployment without one. */
function moveFeeJar(source: Pick<MoveEnd, "feeJar">): Address {
  if (!source.feeJar) {
    throw new WalletError("config.invalid", "The move's deployment has no fee jar")
  }
  return source.feeJar
}

/** `route` as a move's payload runs it: the fee's transfer to `source`'s fee jar comes first. */
export function withMoveFee(
  source: Pick<MoveEnd, "feeJar">,
  fee: bigint,
  route: CompiledRoute,
): CompiledRoute {
  const transfer = { amount: fee, recipient: moveFeeJar(source) }
  return { ...route, transfers: [transfer, ...route.transfers] }
}

/**
 * The withdrawal that pays `executor` to run `compiled` on a burn of `source`'s token, less the fee
 * to `source`'s fee jar. Throws `config.invalid` for a deployment without a fee jar, and
 * `move.routeTooLong` when its recovery data takes more than {@link MOVE_RECOVERY_CHUNKS}.
 */
export function routeWithdrawal(
  executor: string,
  source: Pick<MoveEnd, "feeJar">,
  { route: compiled, calls }: CompiledMove,
  args: Omit<MoveArgs, keyof MoveRouteArgs>,
): Omit<BuiltMove, "measured"> {
  const { operation } = buildMultiStepWithdrawal({
    from: args.from,
    executor: EthAddress.fromString(executor),
    amount: args.amount,
    proverTip: args.proverTip,
    relayerTip: 0n,
    feePoolCut: { amount: args.fee, beneficiary: EthAddress.fromString(moveFeeJar(source)) },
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

/**
 * Every field of a move is fixed-width, so any amounts and secrets size its recovery data. The
 * recovery account is no small number, which the payload would hold as an amount.
 */
export const SIZING_MOVE = {
  from: AztecAddress.ZERO,
  amount: 2n,
  proverTip: 0n,
  fee: 1n,
  minOut: 1n,
  conversionMinOut: 1n,
  recipientCommitment: zeroHash,
  recovery: { salt: Fr.ZERO, account: "0x1111111111111111111111111111111111111111" },
} as const

/** Throws as `buildMove` does when no move in `direction` with `recoveryMemo` can be built. */
export function assertMoveFits(
  route: HoldingRoute,
  direction: MoveDirection,
  recoveryMemo: Buffer,
): void {
  buildMove(route, { ...SIZING_MOVE, direction, recoveryMemo })
}
