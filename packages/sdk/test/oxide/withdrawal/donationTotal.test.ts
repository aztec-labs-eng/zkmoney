import { describe, expect, it } from "vitest"
import type { Address, PublicClient } from "viem"
import { donationTotal } from "../../../src/oxide/withdrawal/donationTotal.js"

const TOKEN = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const SEAL = "0x12f61AB980C463C3eCf53fAD0611eA385d15B866" as Address
const STABLECOIN = "0x1111111111111111111111111111111111111111" as Address
const PLAIN = "0x2222222222222222222222222222222222222222" as Address
const OTHER = "0x3333333333333333333333333333333333333333" as Address

interface Transfer {
  token: Address
  from: Address
  to: Address
  value: bigint
  block: bigint
}

/** An L1 whose `getLogs` filters `transfers` the way a node filters Transfer topics. */
function chainWith(transfers: Transfer[]): Pick<PublicClient, "getLogs"> {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  return {
    getLogs: (async (filter: {
      address: Address
      args: { from: Address[]; to: Address }
      fromBlock: bigint
    }) =>
      transfers
        .filter(
          (t) =>
            same(t.token, filter.address) &&
            filter.args.from.some((from) => same(from, t.from)) &&
            same(t.to, filter.args.to) &&
            t.block >= filter.fromBlock,
        )
        .map((t) => ({ args: { from: t.from, to: t.to, value: t.value } }))) as never,
  }
}

const dai = (n: number) => BigInt(n) * 10n ** 18n

describe("donationTotal", () => {
  const transfers: Transfer[] = [
    { token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(50), block: 10n },
    { token: TOKEN, from: PLAIN, to: SEAL, value: dai(10), block: 20n },
    { token: TOKEN, from: OTHER, to: SEAL, value: dai(1_000), block: 30n },
    { token: TOKEN, from: STABLECOIN, to: OTHER, value: dai(7), block: 40n },
    { token: OTHER, from: STABLECOIN, to: SEAL, value: dai(3), block: 50n },
    { token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(100), block: 60n },
  ]

  it("sums the executors' transfers of the token to the recipient", async () => {
    const totals = await donationTotal(chainWith(transfers), {
      token: TOKEN,
      recipient: SEAL,
      payers: [STABLECOIN, PLAIN],
    })
    expect(totals).toEqual({ total: dai(160), count: 3 })
  })

  it("counts from the first block it is given", async () => {
    const totals = await donationTotal(chainWith(transfers), {
      token: TOKEN,
      recipient: SEAL,
      payers: [STABLECOIN, PLAIN],
      fromBlock: 15n,
    })
    expect(totals).toEqual({ total: dai(110), count: 2 })
  })

  it("is zero with no executor to read", async () => {
    const totals = await donationTotal(chainWith(transfers), {
      token: TOKEN,
      recipient: SEAL,
      payers: [],
    })
    expect(totals).toEqual({ total: 0n, count: 0 })
  })
})
