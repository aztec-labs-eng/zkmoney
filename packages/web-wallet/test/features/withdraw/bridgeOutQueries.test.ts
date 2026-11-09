/** The bridge-out quote and routes Queries, and the floor an answer names. */
import { describe, expect, it, vi } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/front-core"
import {
  ACROSS_INPUT_TO_DAI,
  answerFloor,
  bridgeOutQueries,
  type BridgeOutAsk,
  type BridgeOutPriced,
} from "../../../src/features/withdraw/bridgeOutQuote"
import { DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { defaultConfig } from "../../support/page"
import { testQuery } from "../../support/query"

const ASK: BridgeOutAsk = { chainId: 8453, token: "USDC", amount: 10n ** 19n, proverTip: 3n }
const priced = { withdrawalFee: 100n, proverTip: 3n, acrossFee: 2n, tip: { relayerTip: 50n } }

const queries = (quote: (ask: BridgeOutAsk) => Promise<BridgeOutPriced>) =>
  bridgeOutQueries(
    testQuery(),
    { config: defaultConfig, chain: {} as never },
    {
      tupleOf: async () => DEMO_OXIDE_TUPLE,
      quote: (_facts, ask) => quote(ask),
    },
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

  it("prices again on every read", async () => {
    const quote = vi.fn(async () => priced as never)
    const { bridgeOutQuote } = queries(quote)
    await bridgeOutQuote(ASK).read()
    await bridgeOutQuote({ ...ASK }).read()
    expect(quote).toHaveBeenCalledTimes(2)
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
  it("reads the routes of the deployment that holds the token", async () => {
    const tupleOf = vi.fn(async () => DEMO_OXIDE_TUPLE)
    const { bridgeOutRoutes } = bridgeOutQueries(
      testQuery(),
      { config: { ...defaultConfig, bridge: undefined }, chain: {} as never },
      { tupleOf },
    )
    expect(await bridgeOutRoutes("0xtoken").read()).toEqual([])
    expect(tupleOf).toHaveBeenCalledWith("0xtoken")
  })
})
