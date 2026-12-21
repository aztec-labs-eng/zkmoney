/** The bridge-out quote and routes Queries, and the floor an answer names. */
import { describe, expect, it, vi } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError, SWAP_QUOTE_MAX_AGE_MS, SWAP_QUOTE_REFRESH_MS } from "@obsidion/front-core"
import {
  ACROSS_INPUT_TO_DAI,
  acrossBridgeOut,
  answerFloor,
  bridgeOutQueries,
  type BridgeOutAsk,
  type BridgeOutPriced,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { defaultConfig } from "../../support/page"
import { testQuery } from "../../support/query"

const ASK: BridgeOutAsk = {
  provider: "across",
  l2Token: DEMO_OXIDE_TUPLE.l2Token,
  chainId: 8453,
  token: "USDC",
  amount: 10n ** 19n,
  proverTip: 3n,
}
const priced = {
  withdrawalFee: 100n,
  withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
  proverTip: 3n,
  acrossFee: 2n,
  tip: { relayerTip: 50n },
}

const queries = (quote: (ask: BridgeOutAsk) => Promise<BridgeOutPriced>) =>
  bridgeOutQueries(
    testQuery(),
    { config: defaultConfig, chain: {} as never },
    { bridgeOut: () => null, quote: (_facts, ask) => quote(ask) },
  )

describe("bridgeOutQuote", () => {
  it("answers a priced quote, and a refusal under the floor as a value", async () => {
    const { bridgeOutQuote } = queries(async () => priced as never)
    expect(await bridgeOutQuote(ASK).read()).toEqual({ quote: priced })
    const below = new WalletError("withdraw.bridgeBelowFloor", "below", { data: { floor: "900" } })
    const refused = queries(() => Promise.reject(below)).bridgeOutQuote(ASK)
    expect(await refused.read()).toEqual({ below: true, floor: 900n })
  })

  it("keeps any other failure as the entry's error", async () => {
    const failed = new WalletError("bridge.quoteFailed", "down")
    const entry = queries(() => Promise.reject(failed)).bridgeOutQuote(ASK)
    await expect(entry.read()).rejects.toBe(failed)
    expect(entry.get()).toMatchObject({ status: "failed", error: failed })
  })

  it("prices again once the quote is past its max age", async () => {
    vi.useFakeTimers()
    try {
      const quote = vi.fn(async () => priced as never)
      const { bridgeOutQuote } = queries(quote)
      await bridgeOutQuote(ASK).read()
      await bridgeOutQuote({ ...ASK }).read()
      expect(quote).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(SWAP_QUOTE_MAX_AGE_MS)
      await bridgeOutQuote(ASK).read()
      expect(quote).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("prices again every refresh while a view shows it", async () => {
    vi.useFakeTimers()
    try {
      const quote = vi.fn(async () => priced as never)
      const off = queries(quote)
        .bridgeOutQuote(ASK)
        .subscribe(() => {})
      await vi.advanceTimersByTimeAsync(0)
      expect(quote).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(SWAP_QUOTE_REFRESH_MS)
      expect(quote).toHaveBeenCalledTimes(2)
      off()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("answerFloor", () => {
  it("names a refusal's floor, else the quote's fees, tips and bridge cost", () => {
    expect(answerFloor({ below: true, floor: 900n })).toBe(900n)
    expect(answerFloor({ quote: priced as never })).toBe(
      100n + WITHDRAW_RELAYER_TIP + 3n + 50n + 2n * ACROSS_INPUT_TO_DAI,
    )
  })
})

describe("bridgeOutRoutes", () => {
  it("lists the routes of every provider the page builds, for the deployment that holds the token", async () => {
    const routes = vi.fn(async (token: string) => [{ l2Token: token }] as never)
    const bridgeOut = (id: string) => (id === "across" ? ({ routes } as never) : null)
    const { bridgeOutRoutes } = bridgeOutQueries(
      testQuery(),
      { config: defaultConfig, chain: {} as never },
      { bridgeOut },
    )
    expect(await bridgeOutRoutes("0xtoken").read()).toEqual([{ l2Token: "0xtoken" }])
  })
})

describe("acrossBridgeOut", () => {
  const ACROSS = { apiUrl: "https://across.example", chains: [] }
  /** A retired deployment a link still holds: its own bridge, executor and escrow factory. */
  const RETIRED = {
    ...DEMO_OXIDE_TUPLE,
    bridgeId: "brg-dai-retired",
    l2Token: `0x${"0e".repeat(32)}`,
    portal: `0x${"0e".repeat(20)}`,
    plainWithdrawalExecutor: `0x${"e0".repeat(20)}`,
    acrossBridgeEscrowFactory: `0x${"fe".repeat(20)}`,
    operationExecutor: `0x${"0d".repeat(20)}`,
  }
  const RETIRED_FEE = 7n * 10n ** 16n

  it("prices a link's bridge-out on the MultiStepExecutor and fee jar of the link's deployment", async () => {
    const executor = {
      id: "fea-multistep-v6",
      address: `0x${"e0".repeat(20)}`,
      adapters: { makerPsm: "0xa1", curve: "0xa2", across: "0xa3" },
    }
    const deployment = { ...RETIRED, bridgeKey: "dai", feeJar: `0x${"6a".repeat(20)}` }
    const multiStepExecutor = vi.fn(async (_tuple: typeof deployment) => executor)
    const facts = {
      config: { ...defaultConfig, features: { across: ACROSS } },
      chain: { multiStepExecutor },
    }
    const priceOnExecutor = vi.fn(async () => ({
      acrossFee: 1n,
      minReceived: 2n,
      tip: { relayerTip: 3n },
    }))
    const across = acrossBridgeOut(facts as never, {
      tupleOf: async () => deployment,
      client: () => ({} as never),
      priceOnExecutor: priceOnExecutor as never,
    })

    const quote = await across.quote({ ...ASK, l2Token: RETIRED.l2Token })

    // The fee jar takes the bridge's fee, and no withdrawal relayer is paid.
    expect(quote).toMatchObject({
      withdrawalFee: 10n ** 17n,
      withdrawalRelayerTip: 0n,
      proverTip: ASK.proverTip,
    })
    expect(multiStepExecutor).toHaveBeenCalledWith(deployment)
    expect(priceOnExecutor).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { executor, portal: RETIRED.portal, token: RETIRED.token, feeJar: deployment.feeJar },
      expect.objectContaining({ fee: 10n ** 17n }),
    )
  })

  it("prices a link's bridge-out on the escrow factory of a deployment whose executor lacks Across", async () => {
    const executorAt = vi.fn((address: string) => ({
      read: async () => ({ address, fee: RETIRED_FEE, portal: RETIRED.portal }),
    }))
    // The page names the escrow factory of the link's own deployment, which prices the burn.
    const escrowFactory = vi.fn(async (tuple: typeof RETIRED) => tuple.acrossBridgeEscrowFactory)
    const facts = {
      config: { ...defaultConfig, features: { across: ACROSS } },
      chain: {
        withdrawalExecutorAt: executorAt,
        acrossEscrowFactory: escrowFactory,
        multiStepExecutor: async () => undefined,
      },
    }
    const price = vi.fn(async () => ({ acrossFee: 1n, minReceived: 2n, tip: { relayerTip: 3n } }))
    const tupleOf = vi.fn(async () => RETIRED)
    const across = acrossBridgeOut(facts as never, {
      tupleOf,
      client: () => ({} as never),
      price: price as never,
    })

    const quote = await across.quote({ ...ASK, l2Token: RETIRED.l2Token })

    expect(tupleOf).toHaveBeenCalledWith(RETIRED.l2Token)
    expect(escrowFactory).toHaveBeenCalledWith(RETIRED)
    expect(quote).toMatchObject({ withdrawalFee: RETIRED_FEE, proverTip: ASK.proverTip })
    expect(price).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ acrossBridgeEscrowFactory: RETIRED.acrossBridgeEscrowFactory }),
      expect.objectContaining({ withdrawalFee: RETIRED_FEE }),
    )
  })
})
