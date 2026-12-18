// @vitest-environment node
/** Faster on a withdrawal as ETH: the tip is quoted on wrapped ether's own bridge, in wei. */
import { describe, expect, it, vi } from "vitest"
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
import { EXECUTOR_UNWRAP_BRIDGE, ethUsdFeedOf } from "@obsidion/sdk"
import { investFasterBridge } from "../../../src/flows/withdraw/investFaster"

const DAI_SUBSIDY = `0x${"33".repeat(20)}` as const
const WETH_SUBSIDY = `0x${"44".repeat(20)}` as const
/** A second investing asset's subsidy, on the same exit as wrapped ether. */
const SECOND_SUBSIDY = `0x${"55".repeat(20)}` as const
const NOW = 1_800_000_000n
/** A whole ETH at $2,500. */
const ETH_USD = 2_500n * 10n ** 8n

/** A page read that answers `value`. */
const answered = <T>(value: T) =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })<
    [],
    T
  >("answered", { load: async () => value })()

/** A subsidy that pays any tip whole. */
const WHOLE_SUBSIDY = 10n ** 30n

const MAINNET = 1
const SEPOLIA = 11_155_111

/**
 * An L1 on `chainId` whose gas price the tip quote reads, whose ETH/USD feed answers only at that
 * chain's address, and whose prover subsidies pay what `subsidies` names at each address.
 */
const l1 = (subsidies: Record<string, bigint> = {}, chainId = MAINNET) => {
  const feed = ethUsdFeedOf({ chainId: BigInt(chainId) }).toLowerCase()
  const readContract = vi.fn(
    async ({ functionName, address }: { functionName: string; address?: string }) => {
      if (functionName === "quoteSubsidy") return subsidies[address!] ?? 0n
      if (functionName !== "latestRoundData" && functionName !== "decimals") return 0n
      if (address?.toLowerCase() !== feed) throw new Error(`no feed at ${address}`)
      return functionName === "latestRoundData" ? [1n, ETH_USD, 0n, NOW - 60n, 1n] : 8
    },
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
  ({ id, decimals: 18, held: { tuple: { bridgeKey, proverSubsidy } } } as unknown as SpotAsset)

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

describe("investFasterBridge", () => {
  const load = (
    client: ReturnType<typeof l1>,
    assets: SpotAsset[],
    /** The investing asset whose bridge the tip is quoted on; the deployment's own when unset. */
    assetId: string | undefined,
    chainId = MAINNET,
  ) => {
    const chain = {
      oxideTuple: answered({ proverSubsidy: DAI_SUBSIDY }),
      spotAssets: answered(assets),
      l1Client: () => client,
    }
    return loadFasterWithdrawal(
      createBurnDurations({ db: openDatabase(memoryBackend()) }),
      { config: { l1ChainId: chainId }, chain } as never,
      ESTIMATE as never,
      new AbortController().signal,
      assetId === undefined ? undefined : investFasterBridge(chain, assetId),
    )
  }
  const ASSETS = [
    asset("btc", "wbtc", DAI_SUBSIDY),
    asset("eth", EXECUTOR_UNWRAP_BRIDGE, WETH_SUBSIDY),
    asset("eth2", EXECUTOR_UNWRAP_BRIDGE, SECOND_SUBSIDY),
  ]

  it.each([
    ["mainnet", MAINNET],
    ["Sepolia", SEPOLIA],
  ])(
    "quotes the tip on wrapped ether's own prover subsidy, at %s's ETH price",
    async (_, chainId) => {
      const result = await load(
        l1({ [WETH_SUBSIDY]: WHOLE_SUBSIDY }, chainId),
        ASSETS,
        "eth",
        chainId,
      )

      expect(result.quote.subsidy).toBe(WHOLE_SUBSIDY)
      expect(result.quote.proverTip).toBe(0n)
      expect(result.quote.usdPerEth).toBe(ETH_USD)
      const onMain = await load(
        l1({ [DAI_SUBSIDY]: WHOLE_SUBSIDY }, chainId),
        ASSETS,
        "eth",
        chainId,
      )
      expect(onMain.quote.subsidy).toBe(0n)
    },
  )

  it("prices the tip in wei: far fewer units than the same tip in a dollar token", async () => {
    const inEth = await load(l1(), ASSETS, "eth")
    const inDai = await load(l1(), ASSETS, undefined)

    expect(inEth.quote.proverTip).toBeGreaterThan(0n)
    expect(inEth.quote.proverTip * 100n).toBeLessThan(inDai.quote.proverTip)
  })

  it("quotes each investing asset on its own prover subsidy", async () => {
    const subsidies = { [SECOND_SUBSIDY]: WHOLE_SUBSIDY }

    expect((await load(l1(subsidies), ASSETS, "eth2")).quote.subsidy).toBe(WHOLE_SUBSIDY)
    expect((await load(l1(subsidies), ASSETS, "eth")).quote.subsidy).toBe(0n)
  })

  it.each([
    ["an asset with no exit", "btc"],
    ["an asset the deployment does not hold", "sol"],
  ])("quotes nothing for %s", async (_, assetId) => {
    await expect(load(l1(), ASSETS, assetId)).rejects.toMatchObject({ code: "config.invalid" })
  })
})
