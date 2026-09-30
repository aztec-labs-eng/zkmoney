import { describe, expect, it } from "vitest"
import {
  parseUsdToAtomic,
  sharesLabel,
  splitTicking,
  usdAtomic,
  usdCompactAtomic,
  usdFigureAtomic,
  usdKilo,
} from "../src/features/earn/earnFormat"

const WAD = 10n ** 18n

describe("earnFormat", () => {
  it("formats axis labels", () => {
    expect(usdKilo(16686.8)).toBe("$16.7k")
    expect(usdKilo(10000)).toBe("$10k")
    expect(usdKilo(850)).toBe("$850")
  })

  it("formats compact dollars from base units, cents only when present", () => {
    expect(usdCompactAtomic(1000n * WAD)).toBe("$1,000")
    expect(usdCompactAtomic(1000_020000000000000000n)).toBe("$1,000.02")
    expect(usdCompactAtomic(1000_001183_000000000000n)).toBe("$1,000")
    expect(usdCompactAtomic(1000_005000000000000000n)).toBe("$1,000.01")
    expect(usdCompactAtomic(0n)).toBe("$0")
    expect(usdCompactAtomic(-1000_020000000000000000n)).toBe("-$1,000.02")
  })

  it("splits a value into the cents figure and the four ticking digits, flooring", () => {
    expect(splitTicking(1000_001183_000000000000n)).toEqual({ whole: "$1,000.00", ticking: "1183" })
    expect(splitTicking(1000_009999_999999999999n)).toEqual({ whole: "$1,000.00", ticking: "9999" })
    expect(splitTicking(0n)).toEqual({ whole: "$0.00", ticking: "0000" })
    expect(splitTicking(-5n * WAD)).toEqual({ whole: "$0.00", ticking: "0000" })
  })

  it("formats balances and figures over the shared dollar helpers", () => {
    expect(usdAtomic(1234_560000000000000000n)).toBe("$1,234.56")
    expect(usdAtomic(0n)).toBe("$0.00")
    expect(usdAtomic(-1500000000000000000n)).toBe("-$1.50")
    expect(usdFigureAtomic(115n * WAD)).toBe("$115")
    expect(usdFigureAtomic(500000000000000000n)).toBe("$0.50")
    expect(usdFigureAtomic(1000000000000000n)).toBe("<$0.01")
  })

  it("labels shares in the position token's units", () => {
    const token = { l2Address: "0x1", symbol: "zk-sUSDS", decimals: 18 }
    expect(sharesLabel(951_230000000000000000n, token)).toBe("951.23 zk-sUSDS")
    expect(sharesLabel(1n, token)).toBe("<0.00001 zk-sUSDS")
    expect(sharesLabel(1n * 10n ** 6n, { ...token, decimals: 6 })).toBe("1 zk-sUSDS")
  })

  it("parses typed dollars to base units and rejects what the wallet would not accept", () => {
    expect(parseUsdToAtomic("1,000")).toBe(1000n * WAD)
    expect(parseUsdToAtomic("$25.50")).toBe(25_500000000000000000n)
    expect(parseUsdToAtomic(" .5 ")).toBe(500000000000000000n)
    expect(parseUsdToAtomic("0")).toBe(0n)
    expect(parseUsdToAtomic("")).toBeNull()
    expect(parseUsdToAtomic("1.111")).toBeNull()
    expect(parseUsdToAtomic("1e3")).toBeNull()
    expect(parseUsdToAtomic("abc")).toBeNull()
  })
})
