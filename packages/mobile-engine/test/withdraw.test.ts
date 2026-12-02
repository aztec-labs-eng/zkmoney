import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { memoryStore, type WithdrawalRecord } from "@obsidion/front-core/headless"
import { getAddress, type Address } from "viem"
import { describe, expect, it } from "vitest"
import { quoteWithdrawal, type WithdrawQuoteDeps } from "../src/app/withdraw"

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
  }
}

const unreachable: WithdrawQuoteDeps = {
  chain: { oxideTuple: { read: () => Promise.reject(new Error("read the chain")) } } as never,
  withdrawals: memoryStore({ records: [], hydrated: true }).readonly,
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
