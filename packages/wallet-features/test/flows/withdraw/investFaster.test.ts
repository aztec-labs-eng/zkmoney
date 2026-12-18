// @vitest-environment node
/** Faster on a withdrawal as ETH: the tip is quoted on wrapped ether's own bridge, in wei. */
import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { createPace } from "@obsidion/core/cadence"
import {
  createBurnDurations,
  loadFasterWithdrawal,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import {
  EXECUTOR_UNWRAP_BRIDGE,
  ethUsdFeedOf,
  quoteWithdrawalProverTip,
  type TipTokenPrice,
} from "@obsidion/sdk"
import { wethFasterBridge } from "../../../src/flows/withdraw/investFaster"

const DAI_SUBSIDY = `0x${"33".repeat(20)}` as const
const WETH_SUBSIDY = `0x${"44".repeat(20)}` as const
const NOW = 1_800_000_000n
/** A whole ETH at $2,500. */
const ETH_USD = 2_500n * 10n ** 8n

/** A page read that answers `value`. */
const answered = <T>(value: T) =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })<
    [],
    T
  >("answered", { load: async () => value })()

/** An L1 whose gas price, ETH price and subsidies the tip quote reads. */
const l1 = () => {
  const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === "latestRoundData"
      ? [1n, ETH_USD, 0n, NOW - 60n, 1n]
      : functionName === "decimals"
      ? 8
      : 0n,
  )
  return {
    readContract,
    multicall: vi.fn(async ({ contracts }: { contracts: { functionName: string }[] }) =>
      Promise.all(contracts.map((call) => readContract(call))),
    ),
    getGasPrice: vi.fn(async () => 10n * 10n ** 9n),
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
  }
}

const asset = (id: string, bridgeKey: string, proverSubsidy: string) =>
  ({ id, held: { tuple: { bridgeKey, proverSubsidy } } } as unknown as SpotAsset)

const ESTIMATE = {
  estimate: async () => ({
    epoch: 10,
    checkpointIndex: 3,
    standardEtaSeconds: 2_700,
    tippedEtaSeconds: 1_500,
    worstSpeedupSeconds: 1_200,
    speedupSeconds: 1_200,
    confidence: "measured" as const,
    pastTipCutoff: false,
  }),
}

describe("wethFasterBridge", () => {
  const load = (client: ReturnType<typeof l1>, assets: SpotAsset[], eth: boolean) => {
    const chain = {
      oxideTuple: answered({ proverSubsidy: DAI_SUBSIDY }),
      spotAssets: answered(assets),
      l1Client: () => client,
    }
    return loadFasterWithdrawal(
      createBurnDurations({ db: openDatabase(memoryBackend()) }),
      { config: { l1ChainId: 1 }, chain } as never,
      ESTIMATE as never,
      new AbortController().signal,
      eth ? wethFasterBridge(chain, 1) : undefined,
    )
  }
  const ASSETS = [
    asset("btc", "wbtc", DAI_SUBSIDY),
    asset("eth", EXECUTOR_UNWRAP_BRIDGE, WETH_SUBSIDY),
  ]

  it("quotes the tip on wrapped ether's own prover subsidy, valued at ETH's price", async () => {
    const client = l1()

    const result = await load(client, ASSETS, true)

    const subsidies = client.readContract.mock.calls
      .map(([call]) => call as { functionName: string; address?: string })
      .filter((call) => call.functionName === "quoteSubsidy")
      .map((call) => call.address)
    expect(subsidies).toEqual([WETH_SUBSIDY])
    const eth: TipTokenPrice = { kind: "feed", feed: ethUsdFeedOf({ chainId: 1n }), decimals: 18 }
    expect(result.quote).toEqual(
      await quoteWithdrawalProverTip(client as unknown as PublicClient, {
        chainId: 1n,
        proverSubsidy: WETH_SUBSIDY,
        checkpointCount: 3n,
        token: eth,
      }),
    )
  })

  it("prices the tip in wei: far fewer units than the same tip in a dollar token", async () => {
    const inEth = await load(l1(), ASSETS, true)
    const inDai = await load(l1(), ASSETS, false)

    expect(inEth.quote.proverTip).toBeGreaterThan(0n)
    expect(inEth.quote.proverTip * 100n).toBeLessThan(inDai.quote.proverTip)
  })

  it("quotes nothing while no investing asset leaves as ETH", async () => {
    await expect(load(l1(), [ASSETS[0]!], true)).rejects.toMatchObject({ code: "config.invalid" })
  })
})
