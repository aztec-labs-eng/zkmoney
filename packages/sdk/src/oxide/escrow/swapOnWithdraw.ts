import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  LegacySwapEscrowFactoryAbi,
  SwapEscrowFactoryAbi,
  SwapRoute,
  encodeLegacySwapEscrowDeploy,
  encodeSwapEscrowDeploy,
  predictLegacySwapEscrowAddressLocally,
  predictSwapEscrowAddressLocally,
  type LegacySwapEscrowArgs,
  type SwapEscrowArgs,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
import { encodeEscrowRecoverERC20 } from "@obsidion/l1-contracts/escrow.js"
import { encodeFunctionData, multicall3Abi } from "viem"
import type { Address, Hex } from "viem"
import type { SwapEscrowOutput } from "@obsidion/core/types"
import { MULTICALL3_ADDRESS } from "../../services/sipa/sipaClaim.js"

/** The escrow's committed values, re-exported so consumers name the vendored types directly. */
export type {
  LegacySwapEscrowArgs,
  SwapEscrowArgs,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
export type { SwapEscrowOutput } from "@obsidion/core/types"

/**
 * The values an escrow address commits to, in the layout of the factory that derives it. A `legacy`
 * escrow comes from a factory without `daiForGas`. The wallet makes neither, but either can still
 * need its swap run or its DAI recovered.
 */
export type SwapEscrowCommitment =
  | { layout: "v2"; args: SwapEscrowArgs }
  | { layout: "legacy"; args: LegacySwapEscrowArgs }

export type SwapEscrowLayout = SwapEscrowCommitment["layout"]

export function predictSwapEscrow(factory: Address, commitment: SwapEscrowCommitment): Address {
  return commitment.layout === "v2"
    ? predictSwapEscrowAddressLocally(factory, commitment.args)
    : predictLegacySwapEscrowAddressLocally(factory, commitment.args)
}

/** `factory.deployAndExecute(args)` calldata in the escrow's layout. */
export function encodeSwapEscrowExecute(commitment: SwapEscrowCommitment): Hex {
  return commitment.layout === "v2"
    ? encodeSwapEscrowDeploy(commitment.args)
    : encodeLegacySwapEscrowDeploy(commitment.args)
}

/** `factory.deploy(args)` calldata in the escrow's layout: the clone without the swap. */
export function encodeSwapEscrowDeployOnly(commitment: SwapEscrowCommitment): Hex {
  return commitment.layout === "v2"
    ? encodeFunctionData({
        abi: SwapEscrowFactoryAbi,
        functionName: "deploy",
        args: [commitment.args],
      })
    : encodeFunctionData({
        abi: LegacySwapEscrowFactoryAbi,
        functionName: "deploy",
        args: [commitment.args],
      })
}

/**
 * Who can take back DAI the swap route cannot deliver: `account` signs `recoverERC20` through
 * ERC-1271, and `salt` hides it in the escrow's `recoveryCommitment`.
 */
export interface SwapRecovery {
  account: Address
  salt: Fr
}

const ROUTE_BY_OUTPUT: Record<SwapEscrowOutput, SwapRoute> = {
  USDC: SwapRoute.USDC,
  USDT: SwapRoute.USDT,
  ETH: SwapRoute.ETH,
  DAI: SwapRoute.DAI,
}

export function swapRouteForOutput(output: SwapEscrowOutput): SwapRoute {
  return ROUTE_BY_OUTPUT[output]
}

/** Inverse of `swapRouteForOutput`; undefined for a route id no output maps to. */
export function swapOutputForRoute(route: number): SwapEscrowOutput | undefined {
  return (Object.keys(ROUTE_BY_OUTPUT) as SwapEscrowOutput[]).find(
    (output) => ROUTE_BY_OUTPUT[output] === route,
  )
}

/** An L1 transaction target + calldata for the user's own channel to submit. */
export interface SwapEscrowCall {
  to: Address
  data: Hex
}

/**
 * `recoverERC20` on any `EscrowBase` escrow, the escape hatch for DAI its run cannot deliver: the
 * recovery account's ERC-1271 signature over `escrowERC20RecoveryDigest`, plus the salt and account
 * that open the escrow's `recoveryCommitment`. A reverting `deployAndExecute` unwinds the clone, so
 * an escrow that never ran has no code: the factory's deploy-only `deploy` call and the recovery
 * then ride one Multicall3 `aggregate3`, all-or-nothing, the way {@link buildSipaSweepCall} deploys
 * and sweeps a SIPA. Any EOA can submit.
 */
export function buildEscrowRecoverCall(params: {
  /** Whether the escrow already has code (`getCode` non-empty). */
  deployed: boolean
  escrow: Address
  /** The factory's `deploy(args)` call for this escrow. */
  deploy: SwapEscrowCall
  recovery: SwapRecovery
  signature: Hex
  target: Address
  token: Address
  nonce: Hex
  /** Unix seconds after which the escrow refuses the signature. */
  deadline: bigint
  multicall3?: Address
}): SwapEscrowCall {
  const recoverData = encodeEscrowRecoverERC20({
    recoverySalt: params.recovery.salt.toString() as Hex,
    account: params.recovery.account,
    signature: params.signature,
    target: params.target,
    token: params.token,
    nonce: params.nonce,
    deadline: params.deadline,
  })
  if (params.deployed) {
    return { to: params.escrow, data: recoverData }
  }
  const calls = [
    { target: params.deploy.to, allowFailure: false, callData: params.deploy.data },
    { target: params.escrow, allowFailure: false, callData: recoverData },
  ]
  return {
    to: params.multicall3 ?? MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}
