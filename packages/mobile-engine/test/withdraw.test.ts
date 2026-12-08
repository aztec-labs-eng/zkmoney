import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { memoryStore, type WithdrawalRecord } from "@obsidion/front-core/headless"
import { getAddress, type Address } from "viem"
import { describe, expect, it } from "vitest"
import { quoteWithdrawal, withdrawalSwap, type WithdrawQuoteDeps } from "../src/app/withdraw"

const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const PLAIN = getAddress(`0x${"0e".repeat(20)}`)
const STABLECOIN = getAddress(`0x${"0f".repeat(20)}`)
const TO: Address = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
const TO_LOWER = TO.toLowerCase() as Address
const EXECUTORS: Record<Address, { address: Address; fee: bigint; portal: Address }> = {
  [PLAIN]: { address: PLAIN, fee: 1n, portal: PORTAL },
  [STABLECOIN]: { address: STABLECOIN, fee: 25_000n, portal: PORTAL },
}

const MAINNET_DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const TESTNET_DAI = getAddress(`0x${"0d".repeat(20)}`)
const CASH = getAddress(`0x${"ca".repeat(20)}`)

/**
 * A deployment whose stablecoin and plain executors take different fees, on `token`, and `records`
 * sent before. ether.fi knows `CASH` alone.
 */
function deps(records: Partial<WithdrawalRecord>[] = [], token = TESTNET_DAI): WithdrawQuoteDeps {
  return {
    chain: {
      withdrawalExecutorAt: (address: Address) => ({ read: async () => EXECUTORS[address] }),
      oxideTuple: {
        read: async () => ({
          plainWithdrawalExecutor: PLAIN,
          stablecoinWithdrawalExecutor: STABLECOIN,
          portal: PORTAL,
          token,
        }),
      },
    } as never,
    withdrawals: memoryStore({ records: records as WithdrawalRecord[], hydrated: true }).readonly,
    etherfi: async (address) => address === CASH,
  }
}

const unreachable: WithdrawQuoteDeps = {
  chain: { oxideTuple: { read: () => Promise.reject(new Error("read the chain")) } } as never,
  withdrawals: memoryStore({ records: [], hydrated: true }).readonly,
  etherfi: () => Promise.reject(new Error("read ether.fi")),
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
        coins: ["DAI"],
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

  it.each<[string, Address, Address, object]>([
    ["a deployment that swaps nothing", TESTNET_DAI, CASH, { coins: ["DAI"] }],
    ["mainnet DAI's deployment", MAINNET_DAI, TO, { coins: ["DAI", "USDC", "USDT"] }],
    [
      "mainnet DAI's deployment, to an ether.fi Cash address",
      MAINNET_DAI,
      CASH,
      { coins: ["USDC", "USDT"], etherfi: true },
    ],
  ])("offers the coins on %s", async (_, token, address, offer) => {
    const quote = await quoteWithdrawal(deps([], token), { address })
    expect(quote).toMatchObject(offer)
    expect("etherfi" in quote).toBe("etherfi" in offer)
  })
})

describe("withdrawalSwap", () => {
  const PRICE = { relayerTip: 0n, amountOut: 24_870_000n, decimals: 6 }
  const BURN = 25n * 10n ** 18n

  it.each([
    ["DAI", undefined],
    ["USDC", PRICE],
    ["USDT", PRICE],
  ] as const)("commits a withdrawal arriving as %s to %o", async (coin, commit) => {
    // DAI reads no price: it goes as the account holds it.
    const arrival = (_: Address, amount: bigint) =>
      coin === "DAI"
        ? Promise.reject(new Error("read a price"))
        : Promise.resolve(amount === BURN ? PRICE : undefined)
    expect(await withdrawalSwap(arrival, TO, BURN, coin)).toEqual(commit)
  })

  it("refuses a swap the fee leaves nothing of, before any burn", async () => {
    await expect(withdrawalSwap(async () => undefined, TO, 1n, "USDC")).rejects.toMatchObject({
      code: "withdraw.swapFeeUnavailable",
    })
  })
})
