/** The compact balance read against an RPC that answers, refuses, or answers something else. */
import { describe, expect, it } from "vitest"
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  parseAbiParameters,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import {
  SipaHoldingsUnreadError,
  readSipaHoldings,
} from "../../../src/services/sipa/sipaHoldings.js"

const DAI = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b" as Address
const sipa = (n: number) => `0x${n.toString(16).padStart(40, "a")}` as Address
/** More than one call reads: one takes 2,000 addresses with one token. */
const SIPAS = Array.from({ length: 2_001 }, (_, i) => sipa(i))

/** `HoldingsReader`'s answer for `holders` addresses and one token: nothing held, nothing failed. */
const nothingHeld = (holders: number) =>
  encodeAbiParameters(parseAbiParameters("uint256, uint256[], bytes"), [
    1_700_000_000n,
    [],
    `0x${"00".repeat(Math.ceil((holders * 2) / 8))}`,
  ])

const clientOf = (answer: (data: Hex) => Hex): PublicClient =>
  createPublicClient({
    transport: custom(
      {
        request: async ({ params }: { params: [{ data: Hex }] }) => answer(params[0].data),
      },
      { retryCount: 0 },
    ),
  })

const reads = (data: Hex, address: Address) => data.includes(address.slice(2))

describe("readSipaHoldings", () => {
  it("leaves out the addresses of a call that failed, and keeps the other calls'", async () => {
    const client = clientOf((data) => {
      if (reads(data, SIPAS[0]!)) throw new Error("rate limited")
      return nothingHeld(1)
    })

    expect(await readSipaHoldings(client, SIPAS, [DAI])).toEqual({
      timestamp: 1_700_000_000n,
      balances: new Map([
        [
          SIPAS[2_000],
          new Map([
            [DAI, 0n],
            [zeroAddress, 0n],
          ]),
        ],
      ]),
    })
  })

  it.each<[string, () => Hex, RegExp]>([
    [
      "refuses it",
      () => {
        throw new Error("method blocked")
      },
      /method blocked/,
    ],
    ["answers nothing", () => "0x", /zero data/],
    ["answers one word", () => `0x${"5".padStart(64, "0")}`, /out of bounds/],
    ["answers for fewer addresses", () => nothingHeld(1), /a read of 9 holders/],
  ])("throws what the RPC said, and no address, when it %s", async (_, answer, said) => {
    const [read] = await Promise.allSettled([
      readSipaHoldings(clientOf(answer), SIPAS.slice(0, 9), [DAI]),
    ])

    const error = read.status === "rejected" ? (read.reason as Error) : undefined
    expect(error).toBeInstanceOf(SipaHoldingsUnreadError)
    expect(error!.message).toMatch(said)
    expect(error!.message).not.toContain(SIPAS[0]!.slice(2))
    expect(error!.cause).toBeUndefined()
  })

  it("reads the head's timestamp when it is given no address", async () => {
    const client = clientOf(() => nothingHeld(0))

    expect(await readSipaHoldings(client, [], [DAI])).toEqual({
      timestamp: 1_700_000_000n,
      balances: new Map(),
    })
  })
})
