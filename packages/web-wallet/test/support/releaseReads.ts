/**
 * What a burn reads to request its release, over the relay suites' fakes: the deployment's release
 * contract, its portal's domain, and the node and the L1 a request's quote reads.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getAddress, type Address } from "viem"
import { relayL1, relayWallet } from "./relayBatches"

/** aztec-relay's `OxideWithdrawer`, as a suite's tuple names it. */
export const OXIDE_WITHDRAWER = getAddress(`0x${"0d".repeat(20)}`)

/** The domain of `portal`, as the page reads it. */
export const portalDomain = (portal: string) => ({
  l1Portal: EthAddress.fromString(portal),
  l2Token: AztecAddress.fromStringUnsafe(`0x${"11".repeat(32)}`),
  teeRegistry: EthAddress.fromString(`0x${"7e".repeat(20)}`),
  l1ChainId: 31337n,
  rollupVersion: 1n,
})

/** The L1 a release request's quote reads; any other read answers `predicted`. */
export const releaseL1 = (predicted: Address) => relayL1(predicted).client

/** A node that dates a release request, beside `node`'s own answers. */
export const releaseNode = <T extends object>(node: T) => ({
  ...relayWallet().wallet.node,
  ...node,
})
