/** A deployment, a rail that relays its releases, and a quote: what a burn's release request is built from. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { OXIDE_WITHDRAW_SELECTOR } from "@aztec-relay/oxide/withdraw_args.js"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import type { WithdrawalFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { getAddress } from "viem"

import { buildClaimFpcPolicy } from "../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
} from "../../../src/feePaymentMethod/claimFpc/policyEntries.js"
import type { ObsidionWallet } from "../../../src/obsidion/ObsidionWallet.js"
import { priceRelay, type RelayQuoteInputs } from "../../../src/relay/relayQuote.js"
import type { RelayQuote, RelaySponsor } from "../../../src/relay/sponsoredRelays.js"
import type { ReleaseDeployment } from "../../../src/services/withdrawal/withdrawalRelease.js"

export const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
export const LEDGER = AztecAddress.fromNumberUnsafe(0x1ed9e7)
export const L2_TOKEN = AztecAddress.fromBigIntUnsafe(10n)
export const PORTAL = getAddress(`0x${"11".repeat(20)}`)
export const WITHDRAWER = getAddress(`0x${"0d".repeat(20)}`)
export const JAR = getAddress(`0x${"6a".repeat(20)}`)
export const CHAIN_NOW = 1_800_000_000n

export const inputs: RelayQuoteInputs = {
  baseFee: 2_000_000_000n,
  priorityFee: 100_000_000n,
  claimBaseFee: 1_000_000_000n,
  ethPerFeeAsset: 5_000_000n,
}
export const quote: RelayQuote = { inputs, chainNow: CHAIN_NOW }

/** A domain on `l1ChainId` for the fixture's portal and token. */
export const domainOn = (l1ChainId: bigint): PortalDomain => ({
  l1Portal: EthAddress.fromString(PORTAL),
  l2Token: L2_TOKEN,
  teeRegistry: EthAddress.fromString(`0x${"7e".repeat(20)}`),
  l1ChainId,
  rollupVersion: 7n,
})

export const deployment: ReleaseDeployment = {
  oxideWithdrawer: WITHDRAWER,
  domain: domainOn(1n),
  feeJar: JAR,
}

const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
const price = priceRelay(inputs, { waitsForProof: true, withLatencyTip: true })

/** A rail that relays a release up to the cap, with room above the fixture's quote. */
export const sponsor: RelaySponsor = {
  fpcAddress: FPC,
  fpcArtifact,
  railId: 1,
  policy: await buildClaimFpcPolicy(
    [
      byAnyEntry(),
      ...(await relayForwarderEntries(fpcArtifact)),
      relayEntry(WITHDRAWER, OXIDE_WITHDRAW_SELECTOR, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
    ],
    LEDGER,
  ),
  allowance: 10n ** 24n,
  refillPeriod: 86_400n,
  maxAztecPerGas: price.maxAztecPerGas * 4n,
  maxPriorityAztecPerGas: price.maxPriorityAztecPerGas * 4n,
  maxRelayTip: price.relayTip * 2n,
  maxLatencyTip: 10n ** 20n,
}

/** A PXE that already holds the ledger, so registering it reads nothing. */
export const wallet = {
  pxe: {
    getContractInstance: async () => ({ originalContractClassId: new Fr(1n) }),
    getContractArtifact: async () => ({}),
  },
  node: {},
} as unknown as ObsidionWallet

/** `data` as the enclave returns it: with its randomness and its signature. */
export const signed = (data: WithdrawalFinalizationData): WithdrawalFinalizationData => ({
  ...data,
  randomness: new Fr(0xabcdefn),
  withdrawalSignature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
})
