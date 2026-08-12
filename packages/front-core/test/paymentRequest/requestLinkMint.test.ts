import { describe, expect, it } from "vitest"
import {
  decodeRequestInline,
  formatExpiryDuration,
  mintRequestLink,
  RequestLinkMintError,
  type MintRequestLinkArgs,
} from "../../src/index.js"

const NOW = 1_800_000_000_000
const FIELD_ID = `0x${"0a".repeat(32)}`
const TOKEN_ADDRESS = `0x${"1b".repeat(32)}`
const REQUESTER_ADDRESS = `0x${"2c".repeat(32)}`

function args(overrides: Partial<MintRequestLinkArgs> = {}): MintRequestLinkArgs {
  return {
    requestId: FIELD_ID,
    requesterTag: "alice",
    requesterAddress: REQUESTER_ADDRESS,
    tokenAddress: TOKEN_ADDRESS,
    tokenDecimals: 18,
    tokenSymbol: "BOLD",
    networkId: "0xrollup",
    amountInput: "12.5",
    noteInput: "lunch",
    durationMs: 7 * 86_400_000,
    now: NOW,
    ...overrides,
  }
}

describe("mintRequestLink", () => {
  it("mints a decodable v3 /request# URL", () => {
    const minted = mintRequestLink(args())
    expect(minted.url).toMatch(/^https:\/\/paylink\.zk\.money\/request#/)
    const packet = decodeRequestInline(minted.url.split("#")[1])
    expect(packet).toMatchObject({
      requestId: FIELD_ID,
      requesterTag: "alice",
      requesterAddress: REQUESTER_ADDRESS,
      tokenAddress: TOKEN_ADDRESS,
      tokenDecimals: 18,
      tokenSymbol: "BOLD",
      note: "lunch",
      networkId: "0xrollup",
      expiresAt: NOW + 7 * 86_400_000,
    })
    expect(packet.amountAtomic).toBe(12_500_000_000_000_000_000n)
  })

  it("stamps the row with the join key, token, and mint-time identity", () => {
    const { row } = mintRequestLink(args())
    expect(row).toMatchObject({
      id: FIELD_ID,
      contactTag: "",
      kind: "link",
      direction: "outgoing",
      status: "pending",
      amount: 12.5,
      asset: "BOLD",
      amountAtomic: "12500000000000000000",
      tokenAddress: TOKEN_ADDRESS,
      tokenDecimals: 18,
      requesterTag: "alice",
      requesterAddress: REQUESTER_ADDRESS,
      networkId: "0xrollup",
      createdAt: NOW,
      expiresAt: NOW + 7 * 86_400_000,
    })
  })

  it("mints an any-amount link from a blank or non-positive amount", () => {
    for (const amountInput of ["  ", "0", "-1"]) {
      const minted = mintRequestLink(args({ amountInput }))
      expect(minted.amountLabel).toBe("Any amount")
      expect(minted.row.amount).toBe(0)
      expect(minted.row.amountAtomic).toBe("0")
      expect(decodeRequestInline(minted.url.split("#")[1]).amountAtomic).toBe(0n)
    }
  })

  it("formats the amount label with grouping and 2dp", () => {
    expect(mintRequestLink(args({ amountInput: "1250" })).amountLabel).toBe("$1,250.00")
  })

  it("throws RequestLinkMintError on an unparseable non-empty amount", () => {
    expect(() => mintRequestLink(args({ amountInput: "12,3,4" }))).toThrow(RequestLinkMintError)
  })

  it("omits a blank note", () => {
    const minted = mintRequestLink(args({ noteInput: "   " }))
    expect(minted.note).toBeUndefined()
    expect(decodeRequestInline(minted.url.split("#")[1]).note).toBeUndefined()
  })
})

describe("formatExpiryDuration", () => {
  it("picks the coarsest fitting unit", () => {
    expect(formatExpiryDuration(7 * 86_400_000)).toBe("7 days")
    expect(formatExpiryDuration(86_400_000)).toBe("1 day")
    expect(formatExpiryDuration(5 * 3_600_000)).toBe("5 hours")
    expect(formatExpiryDuration(300_000)).toBe("5 mins")
  })
})
