import { feeAssetToEth } from "@aztec-relay/relay-lib"
import { describe, expect, it } from "vitest"
import {
  claimBaseFee,
  priceLatencyTip,
  priceRelay,
  readRelayQuoteInputs,
  relayerPrice,
  type RelayQuoteInputs,
} from "../../src/relay/relayQuote.js"

const GWEI = 10n ** 9n
const AZTEC = 10n ** 18n
/** 200,000 AZTEC per ETH, so a wei is 200,000 base units. */
const ETH_PER_AZTEC = 5_000_000n

const QUOTE: RelayQuoteInputs = {
  baseFee: 10n * GWEI,
  priorityFee: GWEI,
  claimBaseFee: 4n * GWEI,
  ethPerFeeAsset: ETH_PER_AZTEC,
}

describe("priceRelay", () => {
  it.each([
    {
      call: "a call that runs once its request is in a block",
      opts: { waitsForProof: false, withLatencyTip: false },
      // The 12 gwei a relayer bids over a 10 gwei base fee, plus a quarter, and 2 gwei of priority
      // fee; a 120k-gas claim at 5 gwei, plus half.
      price: {
        maxAztecPerGas: 3_400_000n * GWEI,
        maxPriorityAztecPerGas: 400_000n * GWEI,
        relayTip: 180n * AZTEC,
      },
    },
    {
      call: "a call that waits for a proof",
      opts: { waitsForProof: true, withLatencyTip: false },
      // The same 12 gwei, plus half.
      price: {
        maxAztecPerGas: 4_000_000n * GWEI,
        maxPriorityAztecPerGas: 400_000n * GWEI,
        relayTip: 180n * AZTEC,
      },
    },
    {
      call: "a call with a latency tip",
      opts: { waitsForProof: true, withLatencyTip: true },
      // The claim takes 100k gas more.
      price: {
        maxAztecPerGas: 4_000_000n * GWEI,
        maxPriorityAztecPerGas: 400_000n * GWEI,
        relayTip: 330n * AZTEC,
      },
    },
  ])("prices $call", ({ opts, price }) => {
    expect(priceRelay(QUOTE, opts)).toEqual(price)
  })

  it.each([
    ["a round price", ETH_PER_AZTEC],
    ["a price that does not divide a wei", 5_025_125n],
    ["a price above one wei per base unit", 3n * 10n ** 12n + 7n],
  ])("covers what a relayer checks before it runs the request, at %s", (_, ethPerFeeAsset) => {
    const inputs = { ...QUOTE, ethPerFeeAsset, baseFee: 10n * GWEI + 3n, priorityFee: GWEI + 1n }
    // A relayer's transaction offers 1.2 x the base fee, plus the priority fee.
    const maxFeePerGas = (inputs.baseFee * 12n) / 10n + inputs.priorityFee
    const least = relayerPrice(inputs, { withLatencyTip: false })
    for (const price of [
      least,
      priceRelay(inputs, { waitsForProof: false, withLatencyTip: false }),
    ]) {
      const inEth = (amount: bigint) => feeAssetToEth(amount, ethPerFeeAsset)
      expect(inEth(price.maxAztecPerGas)).toBeGreaterThanOrEqual(maxFeePerGas)
      expect(inEth(price.maxPriorityAztecPerGas)).toBeGreaterThanOrEqual(inputs.priorityFee)
      expect(inEth(price.relayTip)).toBeGreaterThanOrEqual(
        120_000n * (inputs.claimBaseFee + inputs.priorityFee),
      )
    }
    // The least leaves no room: a gas price a hundredth lower is short.
    expect(feeAssetToEth((least.maxAztecPerGas * 99n) / 100n, ethPerFeeAsset)).toBeLessThan(
      maxFeePerGas,
    )
  })

  it("rounds a price up, so a fee of one wei is never priced at nothing", () => {
    const inputs = { baseFee: 1n, priorityFee: 0n, claimBaseFee: 1n, ethPerFeeAsset: 10n ** 13n }
    const price = priceRelay(inputs, { waitsForProof: false, withLatencyTip: false })
    expect(price.maxAztecPerGas).toBe(1n)
    expect(price.maxPriorityAztecPerGas).toBe(0n)
    expect(price.relayTip).toBe(18_000n)
  })
})

describe("priceLatencyTip", () => {
  const tip = (checkpoints: bigint, over: Partial<RelayQuoteInputs> = {}) =>
    priceLatencyTip(
      { ...QUOTE, baseFee: (4n * GWEI) / 10n, priorityFee: GWEI / 10n, ...over },
      checkpoints,
    )

  it("pays for the proof and the tip's claim at the fees read now, with room for them to rise", () => {
    // 1.5M of gas, 37k for the checkpoint and a 220k claim, at 0.5 gwei, plus half.
    expect(tip(1n)).toBe((26_355n * AZTEC) / 100n)
  })

  it.each([
    ["a checkpoint more", () => tip(2n) - tip(1n), (555n * AZTEC) / 100n],
    [
      "a base fee twice as high",
      () => tip(1n, { baseFee: (8n * GWEI) / 10n }) - tip(1n),
      (21_084n * AZTEC) / 100n,
    ],
  ])("grows with %s", (_what, grown, by) => {
    expect(grown()).toBe(by)
  })

  it("ignores the cheap base fee a claim waits for: a proof cannot wait", () => {
    expect(tip(1n, { claimBaseFee: 100n * GWEI })).toBe(tip(1n))
  })
})

describe("readRelayQuoteInputs", () => {
  const ROLLUP = "0x00000000000000000000000000000000000000aa"
  /** An L1 whose latest block is `latest`, whose pending block has `pendingBaseFee`, and whose
   *  rollup prices its fee asset at `ethPerFeeAsset`. */
  function l1At(chain: { history: bigint[]; pendingBaseFee: bigint; ethPerFeeAsset: bigint }) {
    const read: { address?: string; functionName?: string } = {}
    const client = {
      getBlock: async ({ blockTag }: { blockTag?: string }) => ({
        baseFeePerGas: blockTag === "pending" ? chain.pendingBaseFee : -1n,
      }),
      getBlockNumber: async () => BigInt(chain.history.length - 1),
      // viem's fee history ends with the base fee of the block after the newest one.
      getFeeHistory: async () => ({ baseFeePerGas: [...chain.history, chain.pendingBaseFee] }),
      estimateMaxPriorityFeePerGas: async () => 2n * GWEI,
      readContract: async (call: { address: string; functionName: string }) => {
        Object.assign(read, call)
        return chain.ethPerFeeAsset
      },
    }
    const l1 = client as never
    return { reads: { l1, claimBaseFee: () => claimBaseFee(l1) }, read }
  }

  it("reads the pending base fee, the priority fee, a cheap base fee and the rollup's price", async () => {
    // Ten blocks: the cheap base fee is the second lowest, the 10th percentile.
    const history = [9n, 3n, 8n, 1n, 7n, 6n, 5n, 4n, 2n, 10n].map((fee) => fee * GWEI)
    const { reads, read } = l1At({
      history,
      pendingBaseFee: 11n * GWEI,
      ethPerFeeAsset: ETH_PER_AZTEC,
    })

    expect(await readRelayQuoteInputs(reads, ROLLUP)).toEqual({
      baseFee: 11n * GWEI,
      priorityFee: 2n * GWEI,
      claimBaseFee: 2n * GWEI,
      ethPerFeeAsset: ETH_PER_AZTEC,
    })
    expect(read).toMatchObject({ address: ROLLUP, functionName: "getEthPerFeeAsset" })
  })

  it("refuses a rollup that reports no price", async () => {
    const { reads } = l1At({ history: [GWEI], pendingBaseFee: GWEI, ethPerFeeAsset: 0n })
    await expect(readRelayQuoteInputs(reads, ROLLUP)).rejects.toThrow(/no price for its fee asset/)
  })
})
