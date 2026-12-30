/** A proven burn's record, its finalization data and where it is released: what a release request is built from. */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  getHardcodedArtifact,
  priceRelay,
  type ClaimSponsorContext,
  type ObsidionWallet,
  type ReleaseDeployment,
  type RelayQuote,
} from "@obsidion/sdk"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { getAddress, type Address, type Hex } from "viem"
import {
  TEST_RAIL_REGISTERED,
  makeTestClaimFpcConfig,
  openRailSpec,
} from "../../../../sdk/test/utils/claimFpc/testClaimFpcConfig"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { OnNetwork } from "../../../src/types/networkStamp"

export const MINUTE = 60_000
/** When the fixture's burns were mined, in ms. */
export const BURNED_AT = 1_800_000_000_000
/** When they were proven: 40 minutes later. */
export const PROVEN_AT = BURNED_AT + 40 * MINUTE

export const PORTAL = getAddress(`0x${"70".repeat(20)}`)
/** A portal of another bridge the page's deployment lists. */
export const OTHER_PORTAL = getAddress(`0x${"71".repeat(20)}`)
export const WITHDRAWER = getAddress(`0x${"0d".repeat(20)}`)
export const JAR = getAddress(`0x${"6a".repeat(20)}`)
export const EXECUTOR = getAddress(`0x${"e0".repeat(20)}`)
export const L2_TOKEN = AztecAddress.fromBigIntUnsafe(10n)

/** The domain of `portal`, as the page reads it. */
export const domainOf = (portal: Address) => ({
  l1Portal: EthAddress.fromString(portal),
  l2Token: L2_TOKEN,
  teeRegistry: EthAddress.fromString(`0x${"7e".repeat(20)}`),
  l1ChainId: 1n,
  rollupVersion: 7n,
})

/** Where a burn that left `portal` is released. */
export const deploymentOf = (portal: Address = PORTAL): ReleaseDeployment => ({
  oxideWithdrawer: WITHDRAWER,
  domain: domainOf(portal),
  feeJar: JAR,
})

/** A burn's finalization data as the enclave signed it. */
export const FINALIZATION_DATA: WithdrawalFinalizationData = {
  executor: EthAddress.fromString(EXECUTOR),
  amount: 1_000n * 10n ** 18n,
  proverTip: 0n,
  randomness: new Fr(0xabcdefn),
  withdrawalSignature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
  userPayload: Buffer.from("ab".repeat(180), "hex"),
}
/** The same data as a burn's record keeps it. */
export const FINALIZATION_REQUEST = `0x${encodeFinalizationData(FINALIZATION_DATA).toString(
  "hex",
)}` as Hex

export const txHash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
export const requestId = (n: number) => `0x${(0xa000 + n).toString(16).padStart(64, "0")}` as Hex

/**
 * Burn `n` of the account: mined at `BURNED_AT + n` ms, proven at `PROVEN_AT`, unreleased, with its
 * finalization data on record and no request.
 */
export const provenBurn = (
  n: number,
  over: Partial<WithdrawalRecord> = {},
): OnNetwork<WithdrawalRecord> => ({
  localId: `w${n}`,
  networkId: "0xnet",
  recipient: getAddress(`0x${"b0".repeat(20)}`),
  recipientProvenance: "saved-recipient",
  amount: "1000",
  tokenSymbol: "DAI",
  tokenDecimals: 18,
  phase: "finalizing_l1",
  startTime: BURNED_AT + n,
  minedAt: BURNED_AT + n,
  phaseEnteredAt: PROVEN_AT,
  l2TxHash: txHash(n),
  withdrawalId: `0x${(0xd000 + n).toString(16).padStart(64, "0")}`,
  finalizationRequest: FINALIZATION_REQUEST,
  deployment: { portal: PORTAL, l2Token: L2_TOKEN.toString(), executor: EXECUTOR },
  ...over,
})

/** The L1 fees and the chain time a release request is priced and dated at. */
export const QUOTE: RelayQuote = {
  inputs: {
    baseFee: 2_000_000_000n,
    priorityFee: 100_000_000n,
    claimBaseFee: 1_000_000_000n,
    ethPerFeeAsset: 5_000_000n,
  },
  chainNow: 1_800_000_000n,
}

/** A PXE that already holds the rail's ledger, so a request's build reads nothing. */
export const WALLET = {
  pxe: {
    getContractInstance: async () => ({ originalContractClassId: new Fr(1n) }),
    getContractArtifact: async () => ({}),
  },
  node: {},
} as unknown as ObsidionWallet

/** A rail that relays any L1 call. Its caps and its allowance leave room above `QUOTE`'s fees and a latency tip of 400 AZTEC. */
export async function releaseRail(
  over: Partial<ClaimSponsorContext> = {},
): Promise<ClaimSponsorContext> {
  const price = priceRelay(QUOTE.inputs, { waitsForProof: true, withLatencyTip: true })
  return {
    fpcAddress: AztecAddress.fromBigIntUnsafe(0xf9cn),
    fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
    config: (await makeTestClaimFpcConfig([openRailSpec()])).config,
    railId: 1,
    name: TEST_RAIL_REGISTERED,
    gate: "registration",
    allowance: 2_000n * 10n ** 18n,
    refillPeriod: 86_400n,
    maxAztecPerGas: price.maxAztecPerGas * 4n,
    maxPriorityAztecPerGas: price.maxPriorityAztecPerGas * 4n,
    maxRelayTip: price.relayTip * 2n,
    maxLatencyTip: 400n * 10n ** 18n,
    maxRelayLifetime: 86_400n,
    minRelayBalance: 0n,
    maxL2Fee: 500n * 10n ** 18n,
    ...over,
  }
}
