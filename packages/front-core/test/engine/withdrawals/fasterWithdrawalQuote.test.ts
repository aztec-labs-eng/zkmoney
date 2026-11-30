/** One faster-withdrawal quote: where this device's burn lands, and the tip for its checkpoint. */
import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { quoteWithdrawalProverTip } from "@obsidion/sdk"
import { createBurnDurations } from "../../../src/engine/withdrawals/burnDurations"
import { DEFAULT_BURN_LANDING } from "../../../src/engine/withdrawals/burnTiming"
import { loadFasterWithdrawal } from "../../../src/engine/withdrawals/fasterWithdrawalQuote"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import type { WithdrawalSpeedupEstimate } from "../../../src/core/services/bridge/withdrawalSpeedup"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

/** A page read that answers `value`. */
const answered = <T>(value: T) =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })<
    [],
    T
  >("answered", { load: async () => value })()

const PROVER_SUBSIDY = `0x${"33".repeat(20)}` as const
const NOW = 1_800_000_000n

/** An L1 whose gas price, ETH price and subsidy the tip quote reads. */
const l1 = () => {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === "latestRoundData"
      ? [1n, 2_500n * 10n ** 8n, 0n, NOW - 60n, 1n]
      : functionName === "decimals"
      ? 8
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
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
  }
}

const speedup = (speedupSeconds: number): WithdrawalSpeedupEstimate => ({
  epoch: 10 as WithdrawalSpeedupEstimate["epoch"],
  checkpointIndex: 3,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 2_700 - speedupSeconds,
  worstSpeedupSeconds: speedupSeconds,
  speedupSeconds,
  confidence: "measured",
  pastTipCutoff: false,
})

describe("loadFasterWithdrawal", () => {
  it("estimates the burn's landing and quotes the tip for its checkpoint and the deployment's subsidy", async () => {
    const estimate = vi.fn(async () => speedup(1_200))
    const client = l1()

    const result = await loadFasterWithdrawal(
      createBurnDurations({ db: openDatabase(memoryBackend()) }),
      {
        config: { l1ChainId: 1 },
        chain: {
          oxideTuple: answered({ proverSubsidy: PROVER_SUBSIDY }),
          l1Client: () => client,
        },
        speedupEstimator: fixed("speedupEstimator", { estimate }),
      } as never,
      new AbortController().signal,
    )

    expect(estimate).toHaveBeenCalledWith(DEFAULT_BURN_LANDING)
    expect(client.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: PROVER_SUBSIDY, functionName: "quoteSubsidy" }),
    )
    const quote = await quoteWithdrawalProverTip(client as unknown as PublicClient, {
      chainId: 1n,
      proverSubsidy: PROVER_SUBSIDY,
      checkpointCount: 3n,
    })
    expect(result.quote).toEqual(quote)
    expect(quote.proverTip).toBeGreaterThan(0n)
  })
})
