import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import {
  oldVersionValue,
  selectOldVersionTotals,
} from "../../src/core/migration/oldVersionHoldings"
import type { OldVersionKind } from "../../src/core/migration/oldVersionHoldings"

const PORTAL = `0x${"aa".repeat(20)}` as const
const VAULT = `0x${"bb".repeat(20)}` as const
const TOKEN = `0x${"cc".repeat(20)}` as const
const FEED = `0x${"dd".repeat(20)}` as const

/** An L1 where the vault redeems a share for 1.05 assets, the token has 8 decimals and the feed reads $2,000. */
const l1 = {
  readContract: async ({ functionName }: { functionName: string }) =>
    ({
      UNDERLYING: VAULT,
      convertToAssets: 105n * 10n ** 16n,
      decimals: functionName === "decimals" ? 8 : 0,
      latestRoundData: [1n, 2_000n * 10n ** 8n, 100n, 100n, 1n],
    }[functionName]),
  getBlock: async () => ({ timestamp: 100n }),
} as unknown as PublicClient

describe("oldVersionValue", () => {
  it.each([
    ["main", { kind: "main" } as const, 10n ** 18n, 10n ** 18n],
    ["yield", { kind: "yield", portal: PORTAL } as const, 10n ** 18n, 105n * 10n ** 16n],
    ["spot, unpriced", { kind: "spot", token: TOKEN } as const, 10n ** 8n, 10n ** 18n],
    [
      "spot, priced",
      { kind: "spot", token: TOKEN, price: { kind: "chainlink", feed: FEED } } as const,
      10n ** 8n,
      2_000n * 10n ** 18n,
    ],
  ])("values a %s source", async (_, destination, amount, usd) => {
    expect(await oldVersionValue(l1, destination, amount)).toBe(usd)
  })
})

describe("selectOldVersionTotals", () => {
  it("sums each source by its destination; an unplaced source counts as Main's", () => {
    const kinds = new Map<string, OldVersionKind>([
      ["0xsky", "yield"],
      ["0xweth", "spot"],
    ])
    const held = [
      { source: "0xDAI", value: 1n },
      { source: "0xSKY", value: 2n },
      { source: "0xweth", value: 4n },
      { source: "0xunplaced", value: 8n },
    ]
    expect(selectOldVersionTotals(held, kinds)).toEqual({ main: 9n, savings: 2n, invest: 4n })
  })
})
