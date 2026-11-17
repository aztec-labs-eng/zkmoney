import { describe, expect, it } from "vitest"
import type { RequestInlinePacket } from "@obsidion/front-core"
import { requestAmountDisplay } from "../../../src/features/requests/requestLink"

const ROLLUP = "0xrollup"
const L2_TOKEN = `0x${"1b".repeat(32)}`

function packet(overrides: Partial<RequestInlinePacket> = {}): RequestInlinePacket {
  return {
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    amountAtomic: 1_000_000n,
    networkId: ROLLUP,
    tokenAddress: L2_TOKEN,
    tokenDecimals: 6,
    ...overrides,
  }
}

describe("requestAmountDisplay", () => {
  it("scales by the packet decimals, defaulting to 6", () => {
    expect(requestAmountDisplay(packet({ amountAtomic: 12_500_000n }))).toBe("12.5")
    expect(
      requestAmountDisplay(packet({ amountAtomic: 5_000_000n, tokenDecimals: undefined })),
    ).toBe("5")
  })

  it("returns empty for an any-amount link", () => {
    expect(requestAmountDisplay(packet({ amountAtomic: 0n }))).toBe("")
  })
})
