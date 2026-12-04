import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  memoryStore,
  passThroughScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { BridgeOutAnswer } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { getAddress, type Address } from "viem"
import { describe, expect, it } from "vitest"
import { bridgedSession } from "../src/app/bridged"
import { quoteWithdrawal, withdrawNetworks, type WithdrawQuoteDeps } from "../src/app/withdraw"
import { feeCap } from "./support/feeCap"

const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const PLAIN = getAddress(`0x${"0e".repeat(20)}`)
const STABLECOIN = getAddress(`0x${"0f".repeat(20)}`)
const TO: Address = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
const TO_LOWER = TO.toLowerCase() as Address
const EXECUTORS: Record<Address, { address: Address; fee: bigint; portal: Address }> = {
  [PLAIN]: { address: PLAIN, fee: 1n, portal: PORTAL },
  [STABLECOIN]: { address: STABLECOIN, fee: 25_000n, portal: PORTAL },
}

/** A deployment whose stablecoin and plain executors take different fees, and `records` sent before. */
function deps(records: Partial<WithdrawalRecord>[] = []): WithdrawQuoteDeps {
  return {
    chain: {
      withdrawalExecutorAt: (address: Address) => ({ read: async () => EXECUTORS[address] }),
      oxideTuple: {
        read: async () => ({
          plainWithdrawalExecutor: PLAIN,
          stablecoinWithdrawalExecutor: STABLECOIN,
          portal: PORTAL,
        }),
      },
    } as never,
    withdrawals: memoryStore({ records: records as WithdrawalRecord[], hydrated: true }).readonly,
    bridge: {} as never,
  }
}

const unreachable: WithdrawQuoteDeps = {
  chain: { oxideTuple: { read: () => Promise.reject(new Error("read the chain")) } } as never,
  withdrawals: memoryStore({ records: [], hydrated: true }).readonly,
  bridge: {} as never,
}

describe("quoteWithdrawal", () => {
  it.each([
    ["a mixed-case address whose checksum is wrong", "0x8ba1f109551bd432803012645Ac136ddd64DBA72"],
    ["an address one byte short", "0x8ba1f109551bD432803012645Ac136ddd64DBA"],
    ["text that is not hex", "ledger.eth"],
  ])("refuses %s without reading the chain", async (_, address) => {
    await expect(quoteWithdrawal(unreachable, { address })).resolves.toEqual({ valid: false })
  })

  it.each([TO, TO_LOWER])(
    "quotes %s at the stablecoin executor's fee plus the relayer's tip",
    async (address) => {
      expect(await quoteWithdrawal(deps(), { address })).toEqual({
        valid: true,
        fee: (25_000n + WITHDRAW_RELAYER_TIP).toString(),
        firstTime: true,
      })
    },
  )

  it.each<[string, boolean, Partial<WithdrawalRecord>[]]>([
    ["nothing sent before", true, []],
    ["a withdrawal to the address", false, [{ recipient: TO_LOWER, phase: "done" }]],
    ["only a failed withdrawal to it", true, [{ recipient: TO, phase: "failed" }]],
    [
      "only a registration burn to it",
      true,
      [{ recipient: TO, phase: "done", intent: {} as never }],
    ],
    ["a withdrawal to another address", true, [{ recipient: PLAIN, phase: "done" }]],
  ])("with %s, the quote's first time is %s", async (_, firstTime, records) => {
    expect(await quoteWithdrawal(deps(records), { address: TO })).toMatchObject({ firstTime })
  })
})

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
        feesTooHigh: feeCap(false),
        tag: "ada",
        networkId: "1",
        screener: passThroughScreener,
        decimals: 18,
        book: { upsertL1WalletContact: async () => ({} as never) },
        madeLink: () => undefined,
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
