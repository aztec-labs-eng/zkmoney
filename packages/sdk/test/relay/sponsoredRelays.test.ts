/** A flow's L1 calls as a rail's relay requests: priced, dated, charged, and raised after an expiry. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { maxCost, toRelayRequest } from "@aztec-relay/relay-lib"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"

import { buildClaimFpcPolicy } from "../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js"
import {
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
} from "../../src/feePaymentMethod/claimFpc/policyEntries.js"
import { ClaimFpcRelayRefusedError } from "../../src/feePaymentMethod/claimFpc/relayCall.js"
import {
  priceRelay,
  relayerPrice,
  type RelayPrice,
  type RelayQuoteInputs,
} from "../../src/relay/relayQuote.js"
import { relayDeadline } from "../../src/relay/relayRequest.js"
import {
  estimateRelayCharge,
  planSponsoredRelays,
  type PlannedRelay,
  type RelayQuote,
} from "../../src/relay/sponsoredRelays.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const LEDGER = AztecAddress.fromNumberUnsafe(0x1ed9e7)
const TARGET = "0x00000000000000000000000000000000deadbeef"
const SELECTOR = 0x12345678
const GAS_CAP = 500_000n
const CHAIN_NOW = 1_800_000_000n

const fpcArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc)
const policy = await buildClaimFpcPolicy(
  [
    byAnyEntry(),
    ...(await relayForwarderEntries(fpcArtifact)),
    relayEntry(TARGET, SELECTOR, GAS_CAP),
  ],
  LEDGER,
)

const inputs: RelayQuoteInputs = {
  baseFee: 2_000_000_000n,
  priorityFee: 100_000_000n,
  claimBaseFee: 1_000_000_000n,
  ethPerFeeAsset: 5_000_000n,
}
const quote: RelayQuote = { inputs, chainNow: CHAIN_NOW }
const plain = priceRelay(inputs, { waitsForProof: false, withLatencyTip: false })
/** What a relayer takes at the same fees: the least the wallet may offer. */
const least = relayerPrice(inputs, { withLatencyTip: false })

const sponsor = {
  fpcAddress: FPC,
  fpcArtifact,
  railId: 1,
  policy,
  allowance: 10n ** 24n,
  refillPeriod: 86_400n,
  maxAztecPerGas: plain.maxAztecPerGas * 4n,
  maxPriorityAztecPerGas: plain.maxPriorityAztecPerGas * 4n,
  maxRelayTip: plain.relayTip * 2n,
  maxLatencyTip: 10n ** 20n,
}

const data = (word: string): Hex => `0x12345678${word.repeat(32)}`
const relay = (gasLimit: bigint, word = "11"): PlannedRelay => ({
  call: { to: TARGET, data: data(word) },
  gasLimit,
})

/** What the ledger debits for a request of the test's call: aztec-relay's own formula. */
const cost = (
  gasLimit: bigint,
  price: RelayPrice,
  opts: { precondition?: Hex; latencyTip?: bigint } = {},
) =>
  maxCost(
    toRelayRequest(FPC, {
      target: TARGET,
      selector: SELECTOR,
      args: `0x${"11".repeat(32)}`,
      preconditionMessage: opts.precondition,
      gasLimit,
      ...price,
      deadline: relayDeadline(CHAIN_NOW),
      latencyTip: opts.latencyTip ?? 0n,
      latencyDeadline: 0n,
      salt: `0x${"00".repeat(31)}01`,
    }),
  )

describe("planSponsoredRelays", () => {
  it("charges the batch the sum of its requests' max costs", async () => {
    const plan = await planSponsoredRelays(sponsor, quote, [relay(100_000n), relay(300_000n)])

    expect(plan.calls).toHaveLength(2)
    expect(plan.calls.every((call) => call.to.equals(FPC))).toBe(true)
    expect(plan.requests.map((request) => request.maxCost)).toEqual([
      cost(100_000n, plain),
      cost(300_000n, plain),
    ])
    expect(plan.charge).toBe(cost(100_000n, plain) + cost(300_000n, plain))
  })

  it("dates every request at the latest deadline the ledger takes from the chain's time", async () => {
    const plan = await planSponsoredRelays(sponsor, quote, [relay(100_000n), relay(100_000n, "22")])
    expect(plan.requests.map(({ deadline }) => deadline)).toEqual([
      relayDeadline(CHAIN_NOW),
      relayDeadline(CHAIN_NOW),
    ])
  })

  it("gives two equal calls two request ids", async () => {
    const plan = await planSponsoredRelays(sponsor, quote, [relay(100_000n), relay(100_000n)])
    const [first, second] = plan.requests.map(({ requestId }) => requestId)
    expect(first).toMatch(/^0x[0-9a-f]{64}$/)
    expect(second).not.toBe(first)
  })

  it("leaves more base-fee room for a call that waits for a proof", async () => {
    const message: Hex = `0x${"0a".repeat(32)}`
    const plan = await planSponsoredRelays(sponsor, quote, [
      { ...relay(100_000n), precondition: { message } },
    ])
    const proven = priceRelay(inputs, { waitsForProof: true, withLatencyTip: false })
    expect(proven.maxAztecPerGas).toBeGreaterThan(plain.maxAztecPerGas)
    expect(plan.charge).toBe(cost(100_000n, proven, { precondition: message }))
  })

  it("adds a latency tip and its claim's gas to the charge", async () => {
    const latency = { tip: 7n * 10n ** 18n, deadline: CHAIN_NOW + 3_600n }
    const plan = await planSponsoredRelays(sponsor, quote, [{ ...relay(100_000n), latency }])
    const tipped = priceRelay(inputs, { waitsForProof: false, withLatencyTip: true })
    expect(tipped.relayTip).toBeGreaterThan(plain.relayTip)
    expect(plan.charge).toBe(cost(100_000n, tipped, { latencyTip: latency.tip }))
  })

  it.each([
    [1, 125_000n, (plain.relayTip * 3n) / 2n],
    [2, 150_000n, plain.relayTip * 2n],
  ])("raises the gas limit and the tip on attempt %i", async (attempt, gasLimit, relayTip) => {
    const plan = await planSponsoredRelays(sponsor, quote, [{ ...relay(100_000n), attempt }])
    expect(plan.charge).toBe(cost(gasLimit, { ...plain, relayTip }))
  })

  it("stops raising at the entry's gas cap and the rail's tip cap", async () => {
    const plan = await planSponsoredRelays(sponsor, quote, [{ ...relay(400_000n), attempt: 9 }])
    expect(plan.charge).toBe(cost(GAS_CAP, { ...plain, relayTip: sponsor.maxRelayTip }))
  })

  it("offers the rail's caps where they leave less room than the quote", async () => {
    const tight = {
      ...sponsor,
      maxAztecPerGas: least.maxAztecPerGas,
      maxPriorityAztecPerGas: least.maxPriorityAztecPerGas,
      maxRelayTip: least.relayTip,
    }
    for (const attempt of [0, 3]) {
      const plan = await planSponsoredRelays(tight, quote, [{ ...relay(400_000n), attempt }])
      expect(plan.charge).toBe(cost(attempt === 0 ? 400_000n : GAS_CAP, least))
    }
  })

  it.each([
    ["gasPrice", { maxAztecPerGas: least.maxAztecPerGas - 1n }],
    ["priorityGasPrice", { maxPriorityAztecPerGas: least.maxPriorityAztecPerGas - 1n }],
    ["relayTip", { maxRelayTip: least.relayTip - 1n }],
  ])("refuses for its %s a request no relayer would run within the caps", async (reason, cap) => {
    for (const attempt of [0, 3]) {
      await expect(
        planSponsoredRelays({ ...sponsor, ...cap }, quote, [{ ...relay(100_000n), attempt }]),
      ).rejects.toSatisfy(
        (error) => error instanceof ClaimFpcRelayRefusedError && error.reason === reason,
      )
    }
  })

  it("refuses a call the rail's policy has no entry for", async () => {
    const other: PlannedRelay = { call: { to: TARGET, data: "0x87654321" }, gasLimit: 1n }
    await expect(planSponsoredRelays(sponsor, quote, [other])).rejects.toSatisfy(
      (error) => error instanceof ClaimFpcRelayRefusedError && error.reason === "notWhitelisted",
    )
  })
})

describe("estimateRelayCharge", () => {
  it.each([
    ["at once", undefined],
    ["after a proof", { message: `0x${"0a".repeat(32)}` as Hex }],
  ])("is what a request that runs %s is charged for a call without args", async (_, wait) => {
    const bare: PlannedRelay = {
      call: { to: TARGET, data: "0x12345678" },
      gasLimit: 100_000n,
      precondition: wait,
    }
    const { charge } = await planSponsoredRelays(sponsor, quote, [bare])
    expect(estimateRelayCharge(quote, { gasLimit: 100_000n, waitsForProof: !!wait })).toBe(charge)
  })
})
