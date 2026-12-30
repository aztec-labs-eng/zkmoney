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

/** What Across can land on another chain from a withdrawal: the escrow swaps DAI into one of these. */
export type BridgeOutToken = keyof typeof ACROSS_EVM_DESTINATIONS

/** Whether a withdrawal can land `symbol` on another chain at all. */
export const isBridgeOutToken = (symbol: string): symbol is BridgeOutToken =>
  Object.hasOwn(ACROSS_EVM_DESTINATIONS, symbol)

/** Oxide's Across route for `token` to `chainId`; undefined where Across has none. */
export function acrossBridgeRoute(
  token: BridgeOutToken,
  chainId: number,
): AcrossBridgeRoute | undefined {
  const table = ACROSS_EVM_DESTINATIONS[token] as Record<string, { chainId: bigint }>
  const chain = Object.keys(table).find((key) => table[key]!.chainId === BigInt(chainId))
  return chain ? acrossEvmDestination(token, chain as never) : undefined
}

/** What an Across escrow commits to beyond its route. */
export interface AcrossEscrowValues {
  recipient: Address
  /** Across input-token units the escrow keeps back for Across. */
  acrossFee: bigint
  recoveryCommitment: Hex
  relayerTip: bigint
  nonce: Hex
}

/** The args of an Across escrow to `token` on `chainId`; undefined where Across has no route. */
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

/** `factory.deploy(args)`: the clone without the run. */
export function encodeAcrossBridgeEscrowDeployOnly(args: AcrossBridgeEscrowArgs): Hex {
  return encodeFunctionData({
    abi: AcrossBridgeEscrowFactoryAbi,
    functionName: "deploy",
    args: [args],
  })
}

/** A bridge-out's price: what Across keeps and lands, and the release's tip. */
export interface BridgeOutQuote {
  /** Across input-token units the route keeps back for Across. */
  acrossFee: bigint
  /** Output-token units the recipient receives at the swap floor. */
  minReceived: bigint
  /** Across input-token units under which Across refuses the deposit. */
  minDeposit: bigint
  tip: RelayerTipEstimate
}
