import { passThroughScreener } from "@obsidion/front-core/headless"
import { tipsExceedAmount } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { quoteInvestWithdrawal, withdrawFromInvest } from "../src/app/investWithdraw"
import type { EngineInvestLine, InvestWithdrawFigures } from "../src/protocol"

const ETH = 10n ** 18n
const RECIPIENT = `0x${"ab".repeat(20)}`
const LINE = { id: "eth", symbol: "ETH", decimals: 18, units: (2n * ETH).toString() }
const QUOTE = {
  amount: ETH,
  networkFee: ETH / 1000n,
  relayerFloor: ETH / 2000n,
  protocolFee: 0n,
  receives: ETH - ETH / 1000n,
}

/**
 * An account holding 2 ETH in Invest, with a limit of 10 ETH a withdrawal, priced by `price`.
 * `l1AddressActivity` reads what the address holds on Ethereum.
 */
const depsWith = (
  price: () => Promise<typeof QUOTE> = async () => QUOTE,
  l1AddressActivity?: () => unknown,
) => ({
  session: {
    page: {
      l1AddressActivity,
      chain: {
        spotAssets: {
          read: async () => [{ id: "eth", txAmountCap: 10n * ETH }],
        },
      },
    },
    investWithdrawQuote: () => ({ read: price }),
  } as never,
  line: (id: string) => (id === "eth" ? (LINE as EngineInvestLine) : undefined),
})

describe("quoteInvestWithdrawal", () => {
  it("prices nothing until the address passes its checksum, then what the release pays", async () => {
    const deps = depsWith()
    const typing = await quoteInvestWithdrawal(deps, { id: "eth", address: "", amount: "1" })
    expect(typing.figures).toBeUndefined()
    expect(typing.problem).toBeUndefined()
    const mistyped = `0x${"aB".repeat(20)}`
    const bad = await quoteInvestWithdrawal(deps, { id: "eth", address: mistyped, amount: "1" })
    expect(bad.addressInvalid).toBe(true)
    expect(bad.figures).toBeUndefined()
    const priced = await quoteInvestWithdrawal(deps, { id: "eth", address: RECIPIENT, amount: "1" })
    expect(priced.figures).toMatchObject({
      amount: ETH.toString(),
      receives: QUOTE.receives.toString(),
    })
    expect(priced.problem).toBeUndefined()
  })

  it("offers no ETH for gas to a fresh address, which the withdrawal pays in ETH", async () => {
    const fresh = vi.fn(() => ({ read: async () => ({ code: false, nonce: 0, balance: 0n }) }))
    const ask = { id: "eth", address: RECIPIENT, amount: "1" }
    const quote = await quoteInvestWithdrawal(depsWith(undefined, fresh), ask)
    expect(quote.figures).toBeDefined()
    expect(quote).not.toHaveProperty("gas")
    expect(quote.figures).not.toHaveProperty("gas")
    expect(fresh).not.toHaveBeenCalled()
  })

  it("refuses more than the units held before it prices, and says the fees when they leave nothing", async () => {
    const over = await quoteInvestWithdrawal(depsWith(), {
      id: "eth",
      address: RECIPIENT,
      amount: "3",
    })
    expect(over.problem).toEqual({ kind: "overspent" })
    expect(over.figures).toBeUndefined()
    // More places than the asset has would round, so it prices nothing.
    const precise = `0.${"1".repeat(19)}`
    const rounded = await quoteInvestWithdrawal(depsWith(), {
      id: "eth",
      address: RECIPIENT,
      amount: precise,
    })
    expect(rounded.figures).toBeUndefined()
    const fees = depsWith(async () => {
      throw tipsExceedAmount(ETH / 10_000n, ETH / 1000n)
    })
    const dust = await quoteInvestWithdrawal(fees, {
      id: "eth",
      address: RECIPIENT,
      amount: "0.0001",
    })
    expect(dust.problem).toMatchObject({ kind: "fee", feeText: expect.any(String) })
  })
})

describe("withdrawFromInvest", () => {
  it("burns nothing when the review priced another amount than the one sent", async () => {
    const reviewed: InvestWithdrawFigures = {
      amount: ETH.toString(),
      networkFee: QUOTE.networkFee.toString(),
      relayerFloor: QUOTE.relayerFloor.toString(),
      protocolFee: "0",
      receives: QUOTE.receives.toString(),
    }
    const ask = { id: "eth", address: RECIPIENT, amount: "1.5", reviewed }
    await expect(withdrawFromInvest(depsWith(), passThroughScreener, ask)).rejects.toMatchObject({
      code: "invariant",
    })
  })
})
