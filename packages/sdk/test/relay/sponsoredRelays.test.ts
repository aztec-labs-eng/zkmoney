/** A flow's L1 calls as a rail's relay requests: priced, dated, charged, and raised after an expiry. */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { maxCost, toRelayRequest } from "@aztec-relay/relay-lib"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"

import { ClaimFpcRelayRefusedError } from "../../src/feePaymentMethod/claimFpc/relayCall.js"
import {
  RAIL_REGISTERED,
  RAIL_REGISTRATION,
  RAIL_VOUCHER,
} from "../../src/feePaymentMethod/claimFpc/rails.js"
import {
  priceRelay,
  relayerPrice,
  type RelayPrice,
  type RelayQuoteInputs,
} from "../../src/relay/relayQuote.js"
import { RELAY_MAX_LIFETIME_S, relayDeadline } from "../../src/relay/relayRequest.js"
import {
  BATCH_FEE_ROOM,
  estimateRelayCharge,
  planSponsoredRelays,
  relayRequestOptions,
  type PlannedRelay,
  type RelayQuote,
  type RelaySponsor,
} from "../../src/relay/sponsoredRelays.js"
import { makeTestClaimFpcConfig, openRailSpec } from "../utils/claimFpc/testClaimFpcConfig.js"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)
const TARGET = "0x00000000000000000000000000000000deadbeef"
const SELECTOR = 0x12345678
const CHAIN_NOW = 1_800_000_000n
const AZTEC = 10n ** 18n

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

/** A rail that relays any L1 call, with room above the quote. */
const sponsor: RelaySponsor = {
  fpcAddress: FPC,
  fpcArtifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.claimFpc),
  config: (await makeTestClaimFpcConfig([openRailSpec()])).config,
  railId: 1,
  name: "registered",
  gate: "registration",
  allowance: 10n ** 24n,
  refillPeriod: 86_400n,
  maxAztecPerGas: plain.maxAztecPerGas * 4n,
  maxPriorityAztecPerGas: plain.maxPriorityAztecPerGas * 4n,
  maxRelayTip: plain.relayTip * 2n,
  maxLatencyTip: 10n ** 20n,
  maxRelayLifetime: RELAY_MAX_LIFETIME_S,
  minRelayBalance: 0n,
  maxL2Fee: 10n ** 24n,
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

  it.each([
    ["two hours on the registered rail", RAIL_REGISTERED, RELAY_MAX_LIFETIME_S, 7_200n],
    ["no longer than that rail allows", RAIL_REGISTERED, 3_600n, 3_000n],
    ["as long as the ledger takes on a rail that asks once", RAIL_VOUCHER, 86_400n, 85_800n],
    ["as long as a sign-up's rail allows", RAIL_REGISTRATION, 21_600n, 21_000n],
  ])("lets every request run %s", async (_, name, maxRelayLifetime, seconds) => {
    const relays = [relay(100_000n), relay(100_000n, "22")]
    const plan = await planSponsoredRelays({ ...sponsor, name, maxRelayLifetime }, quote, relays)
    const deadline = CHAIN_NOW + seconds
    expect(plan.requests.map((request) => request.deadline)).toEqual([deadline, deadline])
  })

  it("never pays a prover past the request's own deadline", () => {
    const due = (deadline: bigint) =>
      relayRequestOptions(sponsor, quote, {
        ...relay(100_000n),
        latency: { tip: 1n, deadline },
      }).latency?.deadline
    expect(due(CHAIN_NOW + 1_200n)).toBe(CHAIN_NOW + 1_200n)
    expect(due(CHAIN_NOW + 86_400n)).toBe(CHAIN_NOW + 7_200n)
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

  it("stops raising the tip at the rail's cap", async () => {
    const plan = await planSponsoredRelays(sponsor, quote, [{ ...relay(400_000n), attempt: 3 }])
    expect(plan.charge).toBe(cost(700_000n, { ...plain, relayTip: sponsor.maxRelayTip }))
  })

  it("offers a call that keeps expiring no more than its fourth retry did", async () => {
    const roomy = { ...sponsor, maxRelayTip: plain.relayTip * 10n }
    const offered = cost(200_000n, { ...plain, relayTip: plain.relayTip * 3n })
    for (const attempt of [4, 9]) {
      const plan = await planSponsoredRelays(roomy, quote, [{ ...relay(100_000n), attempt }])
      expect(plan.charge).toBe(offered)
    }
  })

  it("offers the rail's caps where they leave less room than the quote", async () => {
    const tight = {
      ...sponsor,
      maxAztecPerGas: least.maxAztecPerGas,
      maxPriorityAztecPerGas: least.maxPriorityAztecPerGas,
      maxRelayTip: least.relayTip,
    }
    for (const [attempt, gasLimit] of [
      [0, 400_000n],
      [3, 700_000n],
    ] as const) {
      const plan = await planSponsoredRelays(tight, quote, [{ ...relay(400_000n), attempt }])
      expect(plan.charge).toBe(cost(gasLimit, least))
    }
  })

  /** The least a request for 400,000 gas costs that a relayer runs at the quote's fees. */
  const runnable = cost(400_000n, least)

  it.each([
    ["a first request", 0],
    ["a raised one", 3],
  ])(
    "lowers %s to a cost the allowance pays, above the least a relayer runs",
    async (_, attempt) => {
      const request = { ...relay(400_000n), attempt }
      const full = (await planSponsoredRelays(sponsor, quote, [request])).charge
      for (const budget of [full, full - 1n, (full + runnable) / 2n, (runnable * 6n) / 5n]) {
        const spendable = budget + BATCH_FEE_ROOM
        const left = await planSponsoredRelays(sponsor, quote, [request], spendable)
        const whole = await planSponsoredRelays({ ...sponsor, allowance: spendable }, quote, [
          request,
        ])
        expect(left.charge).toBeLessThanOrEqual(budget)
        expect(left.charge).toBeGreaterThan(runnable)
        expect(whole.charge).toBe(left.charge)
        if (budget === full) expect(left.charge).toBe(full)
      }
    },
  )

  it("keeps room above the least a relayer runs where the allowance pays for none", async () => {
    const request = { ...relay(400_000n), attempt: 3 }
    const { charge } = await planSponsoredRelays(sponsor, quote, [request], runnable)
    expect(charge).toBeGreaterThan((runnable * 21n) / 20n)
    expect(charge).toBeLessThan((runnable * 6n) / 5n)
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
})

describe("estimateRelayCharge", () => {
  const precondition = { message: `0x${"0a".repeat(32)}` as Hex }
  const latency = { tip: 5n * AZTEC, deadline: CHAIN_NOW + 600n }

  it.each([
    ["runs at once", {}],
    ["waits for a proof", { precondition }],
    ["tips the prover of its checkpoint", { precondition, latency }],
  ] satisfies [string, Partial<PlannedRelay>][])(
    "covers a request that %s, its args and the batch's L2 fee",
    async (_, request) => {
      const gasLimit = 255_000n
      const call = { to: TARGET, data: `0x12345678${"ab".repeat(800)}` } as const
      const { charge } = await planSponsoredRelays(sponsor, quote, [{ call, gasLimit, ...request }])
      const estimate = estimateRelayCharge(quote, {
        gasLimit,
        waitsForProof: "precondition" in request,
        latencyTip: "latency" in request ? latency.tip : undefined,
      })
      expect(estimate).toBeGreaterThanOrEqual(charge + 4n * AZTEC)
      expect(estimate).toBeLessThanOrEqual((charge * 21n) / 20n + 5n * AZTEC)
    },
  )
})
