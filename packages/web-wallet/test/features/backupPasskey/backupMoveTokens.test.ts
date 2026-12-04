// @vitest-environment node
import type { HoldingPrice } from "@obsidion/front-core"
import type { SpendShape } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import copy from "@obsidion/wallet-features/operations/operation.copy"
import moveCopy from "@obsidion/wallet-features/backupPasskey/screens/MoveFundsScreen/MoveFundsScreen.copy"
import { fmt } from "../../../src/lib/fmt"
import { fakeReads } from "../../support/fakeReads"
import { holdingsOf } from "../../support/holdings"

const DAI = 10n ** 18n
const MAIN = { l2Token: "0xmain", portal: "0xmainportal" }
const SAVINGS = { l2Token: "0xsavings", portal: "0xsavingsportal" }
const caps: Record<string, bigint> = { "0xmainportal": 2n * DAI, "0xsavingsportal": 7n * DAI }
const h = vi.hoisted(() => ({
  holdings: undefined as unknown,
  shapes: {} as Record<string, unknown>,
  price: undefined as unknown,
}))

const { backupMoveTokens, moveCap, moveValue, readMoveBalances } = await import(
  "@obsidion/wallet-features/flows/backupPasskey/backupMoveTokens"
)
const { moveSummary } = await import("@obsidion/wallet-features/flows/backupPasskey/fundingFigures")

const reads = fakeReads({
  feeTokenBridgeTuple: async () => MAIN,
  holdings: () => h.holdings,
  bridgeOfToken: async (token: string) => {
    const bridge = [MAIN, SAVINGS].find((b) => b.l2Token === token.toLowerCase())
    if (!bridge) throw new Error(`No oxide bridge lists the token ${token}`)
    return bridge
  },
  txAmountCap: async (portal: string) => caps[portal],
  holdingPrice: async () => {
    if (!h.price) throw new Error("price unread")
    return h.price
  },
}) as never

/** A balance held in `notes`, none of it in deposits. */
const shape = (...notes: bigint[]): SpendShape => ({
  balance: notes.reduce((a, b) => a + b, 0n),
  notes,
  depositTotal: 0n,
})

describe("backupMoveTokens", () => {
  it("moves Main Account's token alone where the deployment has no Savings", async () => {
    h.holdings = Promise.resolve(holdingsOf())
    expect(await backupMoveTokens(reads)).toEqual(["0xmain"])
  })

  it("moves every holding's shares after Main's, so no vault is left behind", async () => {
    h.holdings = Promise.resolve(holdingsOf(SAVINGS, { l2Token: "0xvault" }, { l2Token: "0xMAIN" }))
    expect(await backupMoveTokens(reads)).toEqual(["0xmain", "0xsavings", "0xvault"])
  })
})

describe("moveCap", () => {
  it("is each token's own portal's cap, looked up when asked", async () => {
    expect(await moveCap(reads, "0xmain")).toBe(2n * DAI)
    expect(await moveCap(reads, "0xSAVINGS")).toBe(7n * DAI)
  })
})

describe("readMoveBalances", () => {
  it("reads every moved balance under its own cap", async () => {
    h.holdings = Promise.resolve(holdingsOf(SAVINGS))
    h.shapes = { "0xmain": shape(3n * DAI), "0xsavings": shape(10n * DAI) }
    const balances = await readMoveBalances(reads, async (token) => h.shapes[token] as SpendShape)
    expect(balances).toEqual([
      { token: "0xmain", shape: shape(3n * DAI), cap: 2n * DAI },
      { token: "0xsavings", shape: shape(10n * DAI), cap: 7n * DAI },
    ])
  })
})

describe("moveValue", () => {
  /** A 1.07 share price. */
  const price: HoldingPrice = {
    sharePrice: (107n * DAI) / 100n,
    shareDecimals: 18,
    shareSymbol: "sUSDS",
    assetDecimals: 18,
    assetSymbol: "USDS",
    readAt: 0,
  }

  it("is Main Account's amount, and a holding's shares at the holding's price", async () => {
    h.holdings = Promise.resolve(holdingsOf(SAVINGS))
    h.price = price
    expect(await moveValue(reads, "0xMAIN", 25n * DAI)).toBe(25n * DAI)
    expect(await moveValue(reads, "0xsavings", 100n * DAI)).toBe(107n * DAI)
  })

  it.each([
    ["whose price does not read", SAVINGS, undefined],
    ["no holding of the deployment issues", { l2Token: "0xother" }, price],
  ])("is nothing for shares %s", async (_, held, read) => {
    h.holdings = Promise.resolve(holdingsOf(held))
    h.price = read
    expect(await moveValue(reads, "0xsavings", 100n * DAI)).toBeUndefined()
  })
})

describe("moveSummary", () => {
  it("names a send by its dollars, and names Savings in their place when a share price does not read", () => {
    expect(moveSummary(107n * DAI)).toBe(fmt(copy.moves.toNewAccount, { amount: "$107.00" }))
    expect(moveSummary(undefined, "fromPreviousAccount")).toBe(
      fmt(copy.moves.fromPreviousAccount, { amount: moveCopy.savings }),
    )
  })

  it("drops the cents' fraction, as the Savings balance does", () => {
    expect(moveSummary((25_999n * DAI) / 1000n)).toBe(
      fmt(copy.moves.toNewAccount, { amount: "$25.99" }),
    )
  })
})
