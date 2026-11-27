import { memoryStore, passThroughScreener } from "@obsidion/front-core/headless"
import type { BridgeOutAnswer } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { describe, expect, it } from "vitest"
import { bridgedSession } from "../src/app/bridged"
import { quoteWithdrawal, withdrawNetworks, type WithdrawQuoteDeps } from "../src/app/withdraw"

const NO_OPERATIONS = memoryStore({ records: [], loaded: true, failed: false }).readonly
const ADDRESS = "0x000000000000000000000000000000000000dEaD"
const BASE = 8453

/** What the person reviewed: $9.50 lands. */
const REVIEWED: BridgeOutAnswer = { quote: { minReceived: 9_500_000n } } as never

/**
 * A page whose Across lands on Base. It answers `answer`, except that a send's ask answers the
 * reviewed quote until it is refreshed.
 */
const page = (answer: () => BridgeOutAnswer, sending = false) => {
  const refreshed: unknown[] = []
  const deps = {
    chain: { oxideTuple: { read: async () => ({ l2Token: "0xl2" }) } },
    withdrawals: { get: () => ({ records: [] }) },
    bridge: {
      bridgeOutRoutes: () => ({
        read: async () => [
          {
            provider: "across",
            l2Token: "0xl2",
            chain: { chainId: BASE, name: "Base" },
            tokens: [{ symbol: "USDT" }, { symbol: "USDC" }],
          },
        ],
      }),
      bridgeOutQuote: (ask: { amount: bigint }) => ({
        read: async () => (ask.amount && !refreshed.length && sending ? REVIEWED : answer()),
        refresh: () => refreshed.push(ask),
      }),
    },
  } as unknown as WithdrawQuoteDeps
  return { deps, refreshed }
}

describe("a withdrawal to another chain", () => {
  it("lists the chain with USDC over USDT", async () => {
    const { deps } = page(() => ({ quote: { minReceived: 0n } } as never))
    expect(await withdrawNetworks(deps)).toEqual([{ chainId: BASE, name: "Base", symbol: "USDC" }])
  })

  it("prices the amount: the fee is all that does not land", async () => {
    const { deps } = page(() => ({ quote: { minReceived: 9_500_000n } } as never))
    expect(await quoteWithdrawal(deps, { address: ADDRESS, chainId: BASE, amount: "10" })).toEqual({
      valid: true,
      firstTime: true,
      fee: "500000000000000000",
      lands: { atomic: "9500000", decimals: 6, symbol: "USDC" },
    })
  })

  it("names the least amount the bridge takes, and waits for an amount before pricing", async () => {
    const { deps } = page(() => ({ below: true, floor: 3n }))
    const to = { address: ADDRESS, chainId: BASE }
    expect(await quoteWithdrawal(deps, { ...to, amount: "1" })).toEqual({
      valid: true,
      firstTime: true,
      minimum: "3",
    })
    expect(await quoteWithdrawal(deps, to)).toEqual({ valid: true, firstTime: true })
  })
})

describe("sending a withdrawal to another chain", () => {
  const send = (answer: () => BridgeOutAnswer, lands?: string) => {
    const { deps, refreshed } = page(answer, true)
    const { payments } = bridgedSession(
      { page: deps, operations: { view: NO_OPERATIONS } } as never,
      {
        prepare: async () => {},
        tag: "ada",
        networkId: "1",
        screener: passThroughScreener,
        decimals: 18,
        book: { upsertL1WalletContact: async () => ({} as never) },
      },
    )
    const sent = payments.withdraw.run(
      { amount: "10", address: ADDRESS, chainId: BASE, ...(lands && { lands }) },
      () => {},
    )
    return { sent, refreshed }
  }

  it("refuses one that names nothing landing, before it prices anything", async () => {
    const { sent, refreshed } = send(() => ({ quote: { minReceived: 9_500_000n } } as never))
    await expect(sent).rejects.toMatchObject({ code: "invariant" })
    expect(refreshed).toEqual([])
  })

  it("prices it again, and refuses a price more than 1% under the reviewed one", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_400_000n } } as never),
      "9500000",
    )
    await expect(sent).rejects.toMatchObject({ code: "withdraw.bridgeRepriced" })
    expect(refreshed).toHaveLength(1)
  })

  it("refuses one whose amount fell below the bridge's least since the review", async () => {
    const { sent } = send(() => ({ below: true, floor: 20n }), "9500000")
    await expect(sent).rejects.toMatchObject({ code: "withdraw.bridgeRepriced" })
  })
})
