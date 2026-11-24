import { describe, expect, it } from "vitest"
import type { Address, PublicClient } from "viem"
import { donationTotal } from "../../../src/oxide/withdrawal/donationTotal.js"

const TOKEN = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const PORTAL = "0x4444444444444444444444444444444444444444" as Address
const SEAL = "0x12f61AB980C463C3eCf53fAD0611eA385d15B866" as Address
const STABLECOIN = "0x1111111111111111111111111111111111111111" as Address
const PLAIN = "0x2222222222222222222222222222222222222222" as Address
const OTHER = "0x3333333333333333333333333333333333333333" as Address

interface Transfer {
  tx: string
  token: Address
  from: Address
  to: Address
  value: bigint
  block: bigint
  /** Its log index in the block; before its tx's release when absent. */
  index?: number
}

interface Release {
  tx: string
  portal: Address
  flow: number
  executor: Address
  block: bigint
  /** Its log index in the block; after its tx's transfer when absent. */
  index?: number
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * An L1 whose `getLogs` filters transfers and portal releases the way a node filters topics and
 * block range, refusing a range wider than `cap` blocks, and records each range it was asked for.
 */
function chainWith(
  transfers: Transfer[],
  releases: Release[],
  head = 100n,
  cap?: bigint,
): Pick<PublicClient, "getLogs" | "getBlockNumber"> & { ranges: [bigint, bigint][] } {
  const ranges: [bigint, bigint][] = []
  return {
    ranges,
    getBlockNumber: (async () => head) as never,
    getLogs: (async (filter: {
      address: Address
      event: { name: string }
      args: { from?: Address[]; to?: Address; flow?: number; executor?: Address[] }
      fromBlock: bigint
      toBlock: bigint
    }) => {
      if (cap !== undefined && filter.toBlock - filter.fromBlock + 1n > cap)
        throw new Error("range too wide")
      if (filter.event.name === "Transfer") ranges.push([filter.fromBlock, filter.toBlock])
      const inRange = (block: bigint) => block >= filter.fromBlock && block <= filter.toBlock
      if (filter.event.name === "Transfer")
        return transfers
          .filter(
            (t) =>
              same(t.token, filter.address) &&
              filter.args.from!.some((from) => same(from, t.from)) &&
              same(t.to, filter.args.to!) &&
              inRange(t.block),
          )
          .map((t) => ({
            transactionHash: t.tx,
            blockNumber: t.block,
            logIndex: t.index ?? 0,
            args: { from: t.from, to: t.to, value: t.value },
          }))
      return releases
        .filter(
          (r) =>
            same(r.portal, filter.address) &&
            (filter.args.flow === undefined || r.flow === filter.args.flow) &&
            filter.args.executor!.some((executor) => same(executor, r.executor)) &&
            inRange(r.block),
        )
        .map((r) => ({
          transactionHash: r.tx,
          blockNumber: r.block,
          logIndex: r.index ?? 1,
          args: { flow: r.flow, executor: r.executor },
        }))
    }) as never,
  }
}

const dai = (n: number) => BigInt(n) * 10n ** 18n

describe("donationTotal", () => {
  const transfers: Transfer[] = [
    { tx: "0xa", token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(50), block: 10n },
    { tx: "0xb", token: TOKEN, from: PLAIN, to: SEAL, value: dai(10), block: 20n },
    { tx: "0xc", token: TOKEN, from: OTHER, to: SEAL, value: dai(1_000), block: 30n },
    { tx: "0xd", token: TOKEN, from: STABLECOIN, to: OTHER, value: dai(7), block: 40n },
    { tx: "0xe", token: OTHER, from: STABLECOIN, to: SEAL, value: dai(3), block: 50n },
    { tx: "0xf", token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(100), block: 60n },
    // A refund the portal ran, and an executor transfer with no portal release in its tx.
    { tx: "0x10", token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(400), block: 70n },
    { tx: "0x11", token: TOKEN, from: PLAIN, to: SEAL, value: dai(900), block: 80n },
    // A withdrawal another portal ran.
    { tx: "0x12", token: TOKEN, from: STABLECOIN, to: SEAL, value: dai(800), block: 90n },
  ]
  const releases: Release[] = [
    { tx: "0xa", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 10n },
    { tx: "0xb", portal: PORTAL, flow: 0, executor: PLAIN, block: 20n },
    { tx: "0xd", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 40n },
    { tx: "0xe", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 50n },
    { tx: "0xf", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 60n },
    { tx: "0x10", portal: PORTAL, flow: 1, executor: STABLECOIN, block: 70n },
    { tx: "0x12", portal: OTHER, flow: 0, executor: STABLECOIN, block: 90n },
  ]
  const chain = chainWith(transfers, releases)
  const base = { token: TOKEN, recipient: SEAL, payers: [STABLECOIN, PLAIN], portal: PORTAL }

  it("sums only the token transfers the portal released as withdrawals to the recipient", async () => {
    expect(await donationTotal(chain, base)).toEqual({ total: dai(160), count: 3 })
  })

  it("counts from the first block it is given", async () => {
    expect(await donationTotal(chain, { ...base, fromBlock: 15n })).toEqual({
      total: dai(110),
      count: 2,
    })
  })

  it("reads up to the head in windows and sums every window", async () => {
    const capped = chainWith(transfers, releases, 100n, 25n)
    expect(await donationTotal(capped, { ...base, window: 25n })).toEqual({
      total: dai(160),
      count: 3,
    })
    expect(capped.ranges).toEqual([
      [0n, 24n],
      [25n, 49n],
      [50n, 74n],
      [75n, 99n],
      [100n, 100n],
    ])
  })

  it("adds up across reads that each start after the last one's end", async () => {
    const first = await donationTotal(chain, { ...base, window: 7n, toBlock: 45n })
    const rest = await donationTotal(chain, { ...base, window: 7n, fromBlock: 46n })
    expect({ total: first.total + rest.total, count: first.count + rest.count }).toEqual({
      total: dai(160),
      count: 3,
    })
  })

  it("joins a release and its transfer in a window's first and last block", async () => {
    const edges = chainWith(
      [
        { tx: "0x20", token: TOKEN, from: PLAIN, to: SEAL, value: dai(1), block: 9n },
        { tx: "0x21", token: TOKEN, from: PLAIN, to: SEAL, value: dai(2), block: 10n },
        { tx: "0x22", token: TOKEN, from: PLAIN, to: SEAL, value: dai(4), block: 19n },
      ],
      [
        { tx: "0x20", portal: PORTAL, flow: 0, executor: PLAIN, block: 9n },
        { tx: "0x21", portal: PORTAL, flow: 0, executor: PLAIN, block: 10n },
        { tx: "0x22", portal: PORTAL, flow: 0, executor: PLAIN, block: 19n },
      ],
      30n,
      10n,
    )
    expect(await donationTotal(edges, { ...base, window: 10n })).toEqual({
      total: dai(7),
      count: 3,
    })
  })

  it("pairs each release in a tx with its own executor's transfer before it", async () => {
    const batched = chainWith(
      [
        { tx: "0x30", token: TOKEN, from: PLAIN, to: SEAL, value: dai(5), block: 30n, index: 0 },
        { tx: "0x30", token: TOKEN, from: PLAIN, to: SEAL, value: dai(7), block: 30n, index: 2 },
        { tx: "0x30", token: TOKEN, from: PLAIN, to: SEAL, value: dai(11), block: 30n, index: 4 },
        {
          tx: "0x30",
          token: TOKEN,
          from: STABLECOIN,
          to: SEAL,
          value: dai(13),
          block: 30n,
          index: 6,
        },
        { tx: "0x30", token: TOKEN, from: PLAIN, to: SEAL, value: dai(17), block: 30n, index: 8 },
      ],
      [
        { tx: "0x30", portal: PORTAL, flow: 0, executor: PLAIN, block: 30n, index: 1 },
        // A refund in the same tx claims its own transfer, which then counts nowhere.
        { tx: "0x30", portal: PORTAL, flow: 1, executor: PLAIN, block: 30n, index: 3 },
        { tx: "0x30", portal: PORTAL, flow: 0, executor: PLAIN, block: 30n, index: 5 },
        { tx: "0x30", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 30n, index: 7 },
        // A withdrawal that paid the recipient nothing claims no one else's transfer.
        { tx: "0x30", portal: PORTAL, flow: 0, executor: STABLECOIN, block: 30n, index: 9 },
      ],
    )
    expect(await donationTotal(batched, base)).toEqual({ total: dai(5 + 11 + 13), count: 3 })
  })

  it("is zero with no executor to read", async () => {
    expect(await donationTotal(chain, { ...base, payers: [] })).toEqual({ total: 0n, count: 0 })
  })
})
