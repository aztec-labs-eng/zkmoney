/**
 * One faster-withdrawal quote: where this device's burn lands, its price for its checkpoint, the
 * latency tip a request offers that checkpoint's prover, and the rail's cap on it.
 */
import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { priceLatencyTip, quoteWithdrawalProverTip } from "@obsidion/sdk"
import { createBurnDurations } from "../../../src/engine/withdrawals/burnDurations"
import { DEFAULT_BURN_LANDING } from "../../../src/engine/withdrawals/burnTiming"
import { loadFasterWithdrawal } from "../../../src/engine/withdrawals/fasterWithdrawalQuote"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import type { WithdrawalSpeedupEstimate } from "../../../src/core/services/bridge/withdrawalSpeedup"

const NOW = 1_800_000_000n
/** The fees and the fee asset's price a relay quote reads off the fake L1. */
const FEES = {
  baseFee: 2_000_000_000n,
  priorityFee: 100_000_000n,
  claimBaseFee: 1_000_000_000n,
  ethPerFeeAsset: 5_000_000n,
}

/** An L1 whose gas price and ETH price the price quote reads, and whose fees a relay quote reads. */
const l1 = () => {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === "latestRoundData"
      ? [1n, 2_500n * 10n ** 8n, 0n, NOW - 60n, 1n]
      : functionName === "decimals"
      ? 8
      : functionName === "getEthPerFeeAsset"
      ? FEES.ethPerFeeAsset
      : 0n,
  )
  return {
    readContract,
    multicall: vi.fn(async ({ contracts }: { contracts: { functionName: string }[] }) =>
      Promise.all(
        contracts.map((call) =>
          call.functionName === "getCurrentBlockTimestamp" ? NOW : readContract(call),
        ),
      ),
    ),
    getGasPrice: vi.fn(async () => 10n * 10n ** 9n),
    getBlock: vi.fn(async () => ({ timestamp: NOW, baseFeePerGas: FEES.baseFee })),
    estimateMaxPriorityFeePerGas: vi.fn(async () => FEES.priorityFee),
    getBlockNumber: vi.fn(async () => 0n),
    // The newest entry is the next block's, which a claim's base fee leaves out.
    getFeeHistory: vi.fn(async () => ({ baseFeePerGas: [FEES.claimBaseFee, FEES.claimBaseFee] })),
  }
}

/** A node that names the rollup a relay quote prices the fee asset on, and dates it. */
const node = {
  getL1ContractAddresses: async () => ({
    rollupAddress: EthAddress.fromString(`0x${"70".repeat(20)}`),
  }),
  getBlockData: async () => ({ header: { globalVariables: { timestamp: NOW } } }),
}

const speedup = (speedupSeconds: number): WithdrawalSpeedupEstimate => ({
  epoch: 10 as WithdrawalSpeedupEstimate["epoch"],
  checkpointIndex: 3,
  standardAt: Number(NOW) + 2_700,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 2_700 - speedupSeconds,
  worstSpeedupSeconds: speedupSeconds,
  speedupSeconds,
  confidence: "measured",
  pastTipCutoff: false,
})

describe("loadFasterWithdrawal", () => {
  it("estimates the burn's landing, and prices the speed and the latency tip for its checkpoint", async () => {
    const estimate = vi.fn(async () => speedup(1_200))
    const client = l1()
    const cap = 400n * 10n ** 18n

    const result = await loadFasterWithdrawal(
      createBurnDurations({ db: openDatabase(memoryBackend()) }),
      {
        config: { l1ChainId: 1 },
        chain: { l1Client: () => client },
      } as never,
      { estimator: { estimate }, wallet: { node } as never, maxLatencyTip: async () => cap },
    )

    expect(estimate).toHaveBeenCalledWith(DEFAULT_BURN_LANDING)
    const quote = await quoteWithdrawalProverTip(client as unknown as PublicClient, {
      chainId: 1n,
      checkpointCount: 3n,
    })
    expect(result.quote).toEqual(quote)
    expect(quote.proverTip).toBeGreaterThan(0n)
    // The tip pays for a proof of the epoch's first three checkpoints, at the fees read now.
    expect(result.latencyTip).toBe(priceLatencyTip(FEES, 3n))
    expect(result.latencyTip).toBeGreaterThan(priceLatencyTip(FEES, 2n))
    expect(result.maxLatencyTip).toBe(cap)
    expect(result.relay).toEqual({ inputs: FEES, chainNow: NOW })
  })
})
