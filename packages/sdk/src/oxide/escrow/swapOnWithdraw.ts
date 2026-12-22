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

export type {
  LegacySwapEscrowArgs,
  SwapEscrowArgs,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
export type { SwapEscrowOutput } from "@obsidion/core/types"

export type SwapEscrowCommitment =
  | { layout: "v2"; args: SwapEscrowArgs }
  | { layout: "legacy"; args: LegacySwapEscrowArgs }

export type SwapEscrowLayout = SwapEscrowCommitment["layout"]

export function predictSwapEscrow(factory: Address, commitment: SwapEscrowCommitment): Address {
  return commitment.layout === "v2"
    ? predictSwapEscrowAddressLocally(factory, commitment.args)
    : predictLegacySwapEscrowAddressLocally(factory, commitment.args)
}

export function encodeSwapEscrowExecute(commitment: SwapEscrowCommitment): Hex {
  return commitment.layout === "v2"
    ? encodeSwapEscrowDeploy(commitment.args)
    : encodeLegacySwapEscrowDeploy(commitment.args)
}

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

export function swapOutputForRoute(route: number): SwapEscrowOutput | undefined {
  return (Object.keys(ROUTE_BY_OUTPUT) as SwapEscrowOutput[]).find(
    (output) => ROUTE_BY_OUTPUT[output] === route,
  )
}

export interface SwapEscrowCall {
  to: Address
  data: Hex
}

export function buildEscrowRecoverCall(params: {
  deployed: boolean
  escrow: Address
  deploy: SwapEscrowCall
  recovery: SwapRecovery
  signature: Hex
  target: Address
  token: Address
  nonce: Hex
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
