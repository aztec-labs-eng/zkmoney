import {
  AcrossBridgeEscrowFactoryAbi,
  type AcrossBridgeEscrowArgs,
} from "@obsidion/l1-contracts/across_bridge_on_withdraw.js"
import {
  ACROSS_EVM_DESTINATIONS,
  acrossEvmDestination,
  type AcrossBridgeRoute,
} from "@obsidion/app-client/withdraw_escrows/across_bridge.js"
import { encodeFunctionData, type Address, type Hex } from "viem"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"

export {
  encodeAcrossBridgeEscrowDeploy,
  predictAcrossBridgeEscrowAddressLocally,
  type AcrossBridgeEscrowArgs,
} from "@obsidion/l1-contracts/across_bridge_on_withdraw.js"
export type { AcrossBridgeRoute } from "@obsidion/app-client/withdraw_escrows/across_bridge.js"
export { fetchAcrossDepositStatus } from "@obsidion/app-client/withdraw_escrows/across_api.js"

export type BridgeOutToken = keyof typeof ACROSS_EVM_DESTINATIONS

export function acrossBridgeRoute(
  token: BridgeOutToken,
  chainId: number,
): AcrossBridgeRoute | undefined {
  const table = ACROSS_EVM_DESTINATIONS[token] as Record<string, { chainId: bigint }>
  const chain = Object.keys(table).find((key) => table[key]!.chainId === BigInt(chainId))
  return chain ? acrossEvmDestination(token, chain as never) : undefined
}

export interface AcrossEscrowValues {
  recipient: Address
  acrossFee: bigint
  recoveryCommitment: Hex
  relayerTip: bigint
  nonce: Hex
}

export function acrossBridgeEscrowArgs(
  token: BridgeOutToken,
  chainId: number,
  values: AcrossEscrowValues,
): AcrossBridgeEscrowArgs | undefined {
  const route = acrossBridgeRoute(token, chainId)
  return route && routeEscrowArgs(route, values)
}

function routeEscrowArgs(
  route: AcrossBridgeRoute,
  values: AcrossEscrowValues,
): AcrossBridgeEscrowArgs {
  return {
    acrossInputToken: route.acrossInputToken.toString(),
    destinationChainId: route.destinationChainId,
    recipient: values.recipient,
    acrossOutputToken: route.acrossOutputToken.toString(),
    acrossOutputTokenDecimals: route.acrossOutputTokenDecimals,
    acrossFee: values.acrossFee,
    recoveryCommitment: values.recoveryCommitment,
    relayerTip: values.relayerTip,
    nonce: values.nonce,
  }
}

export function encodeAcrossBridgeEscrowDeployOnly(args: AcrossBridgeEscrowArgs): Hex {
  return encodeFunctionData({
    abi: AcrossBridgeEscrowFactoryAbi,
    functionName: "deploy",
    args: [args],
  })
}

export interface BridgeOutQuote {
  acrossFee: bigint
  minReceived: bigint
  tip: RelayerTipEstimate
}
