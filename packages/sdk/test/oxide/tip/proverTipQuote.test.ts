import { describe, expect, it, vi } from "vitest"
import { quoteProverTip } from "@obsidion/app-client/partial_epoch_proof_profit.js"
import type { PublicClient } from "viem"

import { PROVER_TIP_STEP, quoteWithdrawalProverTip } from "../../../src/oxide/tip/proverTipQuote.js"
import { withMulticall } from "../../utils/withMulticall.js"

const SUBSIDY = `0x${"22".repeat(20)}` as const
const NOW = 1_800_000_000n
const GWEI = 10n ** 9n
const USD_PER_ETH = 2_500n * 10n ** 8n

function client({
  gasPrice = 10n * GWEI,
  answer = USD_PER_ETH,
  updatedAt = NOW - 60n,
  subsidy = 0n,
}: { gasPrice?: bigint; answer?: bigint; updatedAt?: bigint; subsidy?: bigint } = {}) {
  // The ETH/USD feed's reads, and `SUBSIDY`'s quote for one claim.
  const readContract = async (read: {
    address: string
    functionName: string
    args?: readonly unknown[]
  }) => {
    if (read.functionName === "latestRoundData") return [1n, answer, 0n, updatedAt, 1n]
    if (read.functionName === "decimals") return 8
    if (read.address === SUBSIDY && read.functionName === "quoteSubsidy" && read.args?.[0] === 1n) {
      return subsidy
    }
    throw new Error(`unexpected read ${read.functionName} on ${read.address}`)
  }
  return withMulticall({
    readContract,
    getGasPrice: vi.fn(async () => gasPrice),
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
  })
}

const quote = (c: ReturnType<typeof client>, proverSubsidy?: `0x${string}`) =>
  quoteWithdrawalProverTip(c as unknown as PublicClient, { chainId: 1n, proverSubsidy })

// oxide's tip at 1.5x the read price.
const upstreamTip = (gasPrice: bigint, { checkpointCount = 1n, subsidy = 0n } = {}) =>
  quoteProverTip({
    gasPriceWei: (gasPrice * 15_000n) / 10_000n,
    usdPerEth: USD_PER_ETH,
    subsidyForOneClaim: subsidy,
    checkpointCount,
  })
const toCents = (value: bigint) =>
  ((value + PROVER_TIP_STEP - 1n) / PROVER_TIP_STEP) * PROVER_TIP_STEP

describe("quoteWithdrawalProverTip", () => {
  it("quotes oxide's tip at a buffered gas price, rounded up to a cent", async () => {
    const c = client()
    const result = await quote(c)

    expect(result).toEqual({
      proverTip: toCents(upstreamTip(10n * GWEI)),
      gasPriceWei: 10n * GWEI,
      usdPerEth: USD_PER_ETH,
      subsidy: 0n,
    })
    expect(result.proverTip % PROVER_TIP_STEP).toBe(0n)
    expect(result.proverTip).toBeGreaterThanOrEqual(upstreamTip(10n * GWEI))
  })

  it("quotes a later checkpoint higher: the proof's gas grows with each checkpoint it covers", async () => {
    const first = await quote(client())
    const later = await quoteWithdrawalProverTip(client() as unknown as PublicClient, {
      chainId: 1n,
      checkpointCount: 20n,
    })
    expect(later.proverTip).toBe(toCents(upstreamTip(10n * GWEI, { checkpointCount: 20n })))
    expect(later.proverTip).toBeGreaterThan(first.proverTip)
  })

  it("subtracts the prover subsidy for one claim", async () => {
    const subsidy = 5n * 10n ** 18n
    const result = await quote(client({ gasPrice: 100n * GWEI, subsidy }), SUBSIDY)

    expect(result.subsidy).toBe(subsidy)
    expect(result.proverTip).toBe(toCents(upstreamTip(100n * GWEI, { subsidy })))
  })

  it("prices the tip in the portal token's units, net of its subsidy, rounded up to a hundredth", async () => {
    // A $2, 6-dec token: a hundredth of it is 10,000 units.
    const tokenPrice = { usdPerToken: 2n * 10n ** 18n, decimals: 6 }
    const subsidy = 1_234_567n
    const result = await quoteWithdrawalProverTip(
      client({ gasPrice: 100n * GWEI, subsidy }) as unknown as PublicClient,
      { chainId: 1n, proverSubsidy: SUBSIDY, token: { kind: "fixed", price: tokenPrice } },
    )
    const tip = quoteProverTip({
      gasPriceWei: (100n * GWEI * 15_000n) / 10_000n,
      usdPerEth: USD_PER_ETH,
      tokenPrice,
      subsidyForOneClaim: subsidy,
      checkpointCount: 1n,
    })

    expect(tip % 10_000n).not.toBe(0n)
    expect(result.proverTip).toBe(((tip + 9_999n) / 10_000n) * 10_000n)
  })

  it("quotes zero when the subsidy covers the proof", async () => {
    const result = await quote(client({ subsidy: 10n ** 21n }), SUBSIDY)
    expect(result.proverTip).toBe(0n)
  })

  it("refuses a stale price feed", async () => {
    await expect(quote(client({ updatedAt: NOW - 2n * 60n * 60n }))).rejects.toThrow(/stale/)
  })
})
