/**
 * What a burn offers its release: the L1 fees and the chain time read now, its portal's domain, and
 * for a faster burn the latency tip of its checkpoint, due a minute ahead of the standard proof and
 * never after the request's own deadline.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { priceLatencyTip, relayDeadline, type RelayQuote } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS } from "../../../src/engine/withdrawals/fasterWithdrawal"
import { fasterLatency, readReleaseOffer } from "../../../src/engine/withdrawals/releaseOffer"
import { PORTAL, domainOf } from "./releaseFixtures"

/** The latest L2 block's timestamp, in seconds. */
const CHAIN_NOW = 1_800_000_000n
/** The fees and the fee asset's price a quote reads off L1. */
const FEES = {
  baseFee: 2_000_000_000n,
  priorityFee: 100_000_000n,
  claimBaseFee: 1_000_000_000n,
  ethPerFeeAsset: 5_000_000n,
}
const quote: RelayQuote = { inputs: FEES, chainNow: CHAIN_NOW }
/** A burn in its epoch's third checkpoint, finalizable without a tip 45 minutes from now. */
const BURN = { checkpointIndex: 3, standardAt: Number(CHAIN_NOW) + 2_700 }

describe("fasterLatency", () => {
  it("offers the tip that pays a proof of the burn's checkpoints, due a minute ahead of the standard proof", () => {
    expect(fasterLatency(BURN, quote)).toEqual({
      tip: priceLatencyTip(FEES, 3n),
      deadline: BigInt(BURN.standardAt - FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS),
    })
  })

  it("offers more for a burn later in its epoch, whose proof covers more checkpoints", () => {
    const later = fasterLatency({ ...BURN, checkpointIndex: 9 }, quote)
    expect(later.tip).toBeGreaterThan(fasterLatency(BURN, quote).tip)
  })

  it("never names a deadline after the request's own", () => {
    const last = relayDeadline(CHAIN_NOW)
    const far = { ...BURN, standardAt: Number(last) + 3_600 }
    expect(fasterLatency(far, quote).deadline).toBe(last)
    // A standard proof a minute after the request's deadline is due exactly at it.
    const edge = { ...BURN, standardAt: Number(last) + FASTER_WITHDRAWAL_MIN_SPEEDUP_SECONDS }
    expect(fasterLatency(edge, quote).deadline).toBe(last)
  })
})

describe("readReleaseOffer", () => {
  const deps = {
    wallet: {
      node: {
        getL1ContractAddresses: async () => ({
          rollupAddress: EthAddress.fromString(`0x${"70".repeat(20)}`),
        }),
        getBlockData: async () => ({ header: { globalVariables: { timestamp: CHAIN_NOW } } }),
      },
    },
    chain: {
      l1Client: () => ({
        getBlock: async () => ({ baseFeePerGas: FEES.baseFee }),
        estimateMaxPriorityFeePerGas: async () => FEES.priorityFee,
        getBlockNumber: async () => 0n,
        // The newest entry is the next block's, which a claim's base fee leaves out.
        getFeeHistory: async () => ({ baseFeePerGas: [FEES.claimBaseFee, FEES.claimBaseFee] }),
        readContract: async () => FEES.ethPerFeeAsset,
      }),
      portalDomain: (portal: string) => ({ read: async () => domainOf(portal as never) }),
    },
  } as never

  it("reads the fees, the chain's time and the portal's domain, with no latency tip for a standard burn", async () => {
    expect(await readReleaseOffer(deps, PORTAL)).toEqual({
      quote,
      domain: domainOf(PORTAL),
      latency: undefined,
    })
  })

  it("adds a faster burn's latency tip, priced at the fees it read", async () => {
    const offer = await readReleaseOffer(deps, PORTAL, BURN)
    expect(offer.latency).toEqual(fasterLatency(BURN, quote))
  })
})
