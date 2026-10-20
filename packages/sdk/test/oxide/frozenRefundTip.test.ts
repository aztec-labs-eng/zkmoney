import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import { parseGwei, type Address, type PublicClient } from "viem"
import { ETH_USD_FEED_DECIMALS, weiToUSD } from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { FROZEN_REFUND_GAS, quoteFrozenRefundTip } from "../../src/oxide/frozenRefundTip.js"
import { ethUsdFeedOf, type TipTokenPrice } from "../../src/oxide/tipQuote.js"

const NOW = 1_800_000_000n
const PRIORITY_FEE = parseGwei("1")
const ETH_USD = 4000n * 10n ** ETH_USD_FEED_DECIMALS
const VAULT = "0x0000000000000000000000000000000000005a5e" as Address

function fakeClient(baseFee: bigint, { updatedAt = NOW, assetsPerShare = 10n ** 18n } = {}) {
  return {
    getBlock: vi.fn(async () => ({ number: 7n, baseFeePerGas: baseFee, timestamp: NOW })),
    estimateMaxPriorityFeePerGas: vi.fn(async () => PRIORITY_FEE),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "convertToAssets"
        ? assetsPerShare
        : ([1n, ETH_USD, 0n, updatedAt, 1n] as const),
    ),
  }
}

const quote = (client: ReturnType<typeof fakeClient>, token?: TipTokenPrice) =>
  quoteFrozenRefundTip(client as unknown as PublicClient, { chainId: 1n, token })

describe("quoteFrozenRefundTip", () => {
  it("prices the refund's measured gas at the relayer's quote price, with the wallet's margin", async () => {
    const baseFee = parseGwei("10")
    const client = fakeClient(baseFee)
    const fees = await estimateL1OperationFeeValues(client as unknown as PublicClient)
    const minPayout = gasCostAtQuotePrice(
      FROZEN_REFUND_GAS + 2n * UINT256_EXTRA_CALLDATA_GAS,
      { number: 7n, baseFeePerGas: baseFee },
      fees,
      weiToUSD(WEI_PER_ETH, ETH_USD),
    )

    const tip = await quote(client)

    expect(tip).toEqual({
      minPayout,
      relayerTip: (minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / 10_000n,
    })
    // A 10 gwei base fee at $4,000 ETH asks for more than 100 DAI, not a fixed 0.1 DAI.
    expect(tip.relayerTip).toBeGreaterThan(100n * 10n ** 18n)
    expect(client.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: ethUsdFeedOf({ chainId: 1n }) }),
    )
  })

  it("prices the tip in the source token", async () => {
    const client = fakeClient(parseGwei("10"), { assetsPerShare: 2n * 10n ** 18n })
    const dollars = await quote(client)
    const shares = await quote(client, {
      kind: "vault",
      vault: VAULT,
      decimals: 18,
      assetDecimals: 18,
    })
    expect(shares.minPayout).toBe(dollars.minPayout / 2n)
  })

  it("rises with the L1 base fee", async () => {
    const low = await quote(fakeClient(parseGwei("1")))
    const high = await quote(fakeClient(parseGwei("20")))
    expect(high.relayerTip).toBeGreaterThan(low.relayerTip)
  })

  it("fails instead of quoting from a stale price", async () => {
    await expect(
      quote(fakeClient(parseGwei("1"), { updatedAt: NOW - 2n * 60n * 60n })),
    ).rejects.toThrow("stale")
  })
})

describe("a refund pays no executor fee", () => {
  it("never reads the executor's FEE", async () => {
    const client = fakeClient(parseGwei("10"))
    await quote(client)
    expect(client.readContract.mock.calls.map(([call]) => call.functionName)).not.toContain("FEE")
  })

  it("matches oxide's FeeChargingExecutorBase, which charges FEE on Flow.Withdrawal alone", () => {
    const source = readFileSync(
      new URL(
        "../../../../vendor/oxide/l1-contracts/src/periphery/FeeChargingExecutorBase.sol",
        import.meta.url,
      ),
      "utf8",
    )
    const execute = source.slice(
      source.indexOf("function execute("),
      source.indexOf("function _execute("),
    )
    const [withdrawal, otherFlows] = execute.split("} else {")
    expect(withdrawal).toContain("if (_flow == IExecutor.Flow.Withdrawal) {")
    expect(withdrawal).toContain("ASSET.safeTransfer(BENEFICIARY, fee)")
    // Every other flow, the portal's refunds among them, runs on the full amount.
    expect(otherFlows).toContain("_execute(_flow, _amount, _userPayload, _relayerPayload)")
    expect(execute.match(/BENEFICIARY/g)).toHaveLength(1)
  })
})
