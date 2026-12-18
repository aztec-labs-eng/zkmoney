import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import type { AssetPrice } from "@obsidion/front-core/headless"
import {
  assetFigure,
  coinFigure,
  displayDecimals,
  requestAmountLabel,
  toCents,
  unitsUsd,
  usdBalance,
  usdCharge,
  usdFigure,
  usdFromCents,
} from "../src/format"

describe("toCents", () => {
  it("rounds an 18-decimal amount down, or up only when a fraction of a cent remains", () => {
    const cent = 10n ** 16n
    expect(toCents(123n * cent, 18, true)).toBe(123n)
    expect(toCents(123n * cent + 1n, 18, false)).toBe(123n)
    expect(toCents(123n * cent + 1n, 18, true)).toBe(124n)
  })

  it("scales a token with two or fewer decimals up to cents", () => {
    expect(toCents(5n, 2, false)).toBe(5n)
    expect(toCents(5n, 0, false)).toBe(500n)
  })
})

describe("usdFromCents", () => {
  it("groups the dollars and keeps two cent digits", () => {
    expect(usdFromCents(123456n)).toBe("$1,234.56")
    expect(usdFromCents(5n)).toBe("$0.05")
    expect(usdFromCents(0n)).toBe("$0.00")
  })

  it("signs a negative amount before the dollar sign", () => {
    expect(usdFromCents(-150n)).toBe("-$1.50")
  })
})

describe("usdCharge", () => {
  it.each([
    [123_456n, 4, "$12.34"],
    [99n, 4, "<$0.01"],
    [0n, 4, "$0.00"],
  ])("truncates %s to cents, and never shows a charge as free", (atomic, decimals, text) => {
    expect(usdCharge(atomic, decimals)).toBe(text)
  })
})

describe("usdBalance", () => {
  it("groups a balance string to two decimals, and keeps one that is not a number", () => {
    expect(usdBalance("1234.5")).toBe("$1,234.50")
    expect(usdBalance("n/a")).toBe("$n/a")
  })
})

describe("requestAmountLabel", () => {
  it("shows a fixed amount as grouped dollars, and no figure for an any-amount link", () => {
    expect(requestAmountLabel({ atomic: 1_234_500_000_000_000_000_000n, decimals: 18 })).toBe(
      usdBalance("1234.5"),
    )
    expect(requestAmountLabel({ atomic: 0n, decimals: 18 })).not.toMatch(/\$/)
  })
})

describe("usdFigure", () => {
  it("renders dollars, dropping cents on whole amounts", () => {
    expect(usdFigure("0.5")).toBe("$0.50")
    expect(usdFigure("115")).toBe("$115")
  })
  it("never renders a real charge as free", () => {
    expect(usdFigure("0.001")).toBe("<$0.01")
    expect(usdFigure("0")).toBe("$0")
  })
})

/** The figure `coinFigure` shows for `amount` of a coin with `decimals`, and the symbol after it. */
const shown = (amount: string, decimals: number, symbol: string, label?: string) => {
  const [figure, after, ...rest] = coinFigure(
    parseUnits(amount, decimals),
    decimals,
    symbol,
    label,
  ).split(" ")
  expect(after).toBe(label ?? symbol)
  expect(rest).toEqual([])
  return figure
}

describe("displayDecimals", () => {
  it("shows ETH and BTC coins to 5 places, any case, and the rest to cents", () => {
    for (const s of ["ETH", "weth", "BTC", "WBTC", "cbBTC", "tBTC"])
      expect(displayDecimals(s)).toBe(5)
    for (const s of ["USDC", "DAI", "USDT", "SHIB"]) expect(displayDecimals(s)).toBe(2)
  })
})

describe("assetFigure", () => {
  const E18 = 10n ** 18n

  it.each([
    [0n, 18, "ETH", "0 ETH"],
    [E18 / 2n, 18, "ETH", "0.5 ETH"],
    [42_139_999_999_999_999n, 18, "ETH", "0.04213 ETH"],
    [499_996n * 10n ** 12n, 18, "ETH", "0.49999 ETH"],
    [1234n * E18, 18, "ETH", "1234 ETH"],
    [9_999_999_999_999n, 18, "ETH", "<0.00001 ETH"],
    [25_000_000n, 8, "WBTC", "0.25 WBTC"],
    [1_999_999n, 6, "USDC", "1.99 USDC"],
  ])(
    "floors %s base units to the coin's decimals, never to none",
    (units, decimals, symbol, text) => {
      expect(assetFigure(units, decimals, symbol)).toBe(text)
    },
  )

  it.each([
    [E18 / 2n, "0.50 ETH"],
    [29_091_000_000_000_000n, "0.029 ETH"],
    [12n * E18, "12.00 ETH"],
    [E18 / 3n, "0.3333 ETH"],
    [10n ** 13n, "<0.0001 ETH"],
  ])("shows %s wei between the places asked for, floored, never as none", (units, text) => {
    expect(assetFigure(units, 18, "ETH", { min: 2, max: 4 })).toBe(text)
  })
})

describe("coinFigure", () => {
  it("groups a stablecoin to the cent, rounding half up", () => {
    expect(shown("2499.654", 6, "USDC")).toBe("2,499.65")
    expect(shown("2499.655", 6, "USDC")).toBe("2,499.66")
    expect(shown("2499.5", 6, "USDC")).toBe("2,499.50")
    expect(shown("2500", 18, "DAI")).toBe("2,500")
    expect(shown("0", 18, "DAI")).toBe("0")
  })

  it("shows a fine coin to 5 places, dropping trailing zeros", () => {
    expect(shown("0.0123456", 18, "ETH")).toBe("0.01235")
    expect(shown("1234.5", 8, "WBTC")).toBe("1,234.5")
    expect(shown("0", 18, "ETH")).toBe("0")
  })

  it("never shows dust as zero", () => {
    expect(shown("0.000001", 18, "ETH")).toBe("<0.00001")
    expect(shown("0.000005", 18, "ETH")).toBe("0.00001")
    expect(shown("0.001", 6, "USDC")).toBe("<0.01")
    expect(shown("0.005", 6, "USDC")).toBe("0.01")
  })

  it("keeps every digit past 2^53", () => {
    expect(shown("123456789012345678.12", 18, "DAI")).toBe("123,456,789,012,345,678.12")
  })

  it("shows a coin with fewer decimals than its display places exactly", () => {
    expect(shown("1.5", 1, "ETH")).toBe("1.5")
  })

  it("names a coin by its label at its symbol's places", () => {
    expect(shown("0.0123456", 18, "ETH", "WETH.e")).toBe("0.01235")
  })
})

describe("unitsUsd", () => {
  /** $1,729.25 at 8 decimals. */
  const PRICE: AssetPrice = { usd: 172_925_000_000n, at: 100 }
  const E13 = 10n ** 13n

  it.each([
    // The 0.00007 ETH protocol fee at $1,729.25.
    [7n * E13, "$0.12"],
    [50_000n * E13, "$864.62"],
  ])("prices %s wei at the asset's price", (units, usd) => {
    expect(unitsUsd(units, 18, PRICE)).toBe(usd)
  })

  it("names no worth while the price is unread", () => {
    expect(unitsUsd(7n * E13, 18, undefined)).toBeUndefined()
  })
})
