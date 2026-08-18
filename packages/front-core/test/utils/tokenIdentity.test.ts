import { describe, expect, it } from "vitest"
import {
  canonicalizeTokenSymbolsInText,
  canonicalTokenSymbol,
  isWalletTokenSymbol,
  selectWalletAsset,
} from "../../src/utils/tokenIdentity"
import type { Asset } from "../../src/types/tokens"

const asset = (over: Partial<Asset>): Asset => ({
  name: "BOLD",
  symbol: "BOLD",
  address: "0xaaa",
  decimals: 18,
  balance: 0,
  publicBalance: 0,
  privateBalance: 0,
  price: 1,
  change: 0,
  changeAmount: 0,
  logo: "bold.png",
  ...over,
})

describe("isWalletTokenSymbol", () => {
  it("accepts the current symbol and every legacy alias", () => {
    expect(isWalletTokenSymbol("DAI")).toBe(true)
    expect(isWalletTokenSymbol("BOLD")).toBe(true)
    expect(isWalletTokenSymbol("USDC")).toBe(true)
  })

  it("is case-insensitive, matching the existing asset-key scan", () => {
    expect(isWalletTokenSymbol("dai")).toBe(true)
    expect(isWalletTokenSymbol("bold")).toBe(true)
    expect(isWalletTokenSymbol("Usdc")).toBe(true)
  })

  it("rejects symbols that are not this token", () => {
    expect(isWalletTokenSymbol("ETH")).toBe(false)
    expect(isWalletTokenSymbol("??")).toBe(false)
    expect(isWalletTokenSymbol("")).toBe(false)
  })

  it("never lists the current symbol as its own legacy alias", () => {
    // A rename that forgets to drop the outgoing symbol from the alias list makes
    // every "is this stale?" question answer yes.
    expect(isWalletTokenSymbol("BOLD", { current: "DAI", legacy: ["BOLD"] })).toBe(true)
    expect(isWalletTokenSymbol("DAI", { current: "DAI", legacy: ["BOLD"] })).toBe(true)
  })
})

describe("selectWalletAsset", () => {
  it("returns the row at the active address even when another row shares its symbol", () => {
    // The property that survives canonicalization: once display fields are
    // canonical, symbol comparison stops telling the two rows apart.
    const stale = asset({ address: "0xstale", balance: 999 })
    const live = asset({ address: "0xlive", balance: 5 })

    expect(selectWalletAsset([stale, live], "0xlive")).toBe(live)
  })

  it("matches the active address case-insensitively", () => {
    const live = asset({ address: "0xAbC" })
    expect(selectWalletAsset([live], "0xabc")).toBe(live)
  })

  it("returns the sole candidate when no active address is known", () => {
    const live = asset({ address: "0xlive" })
    expect(selectWalletAsset([live], null)).toBe(live)
  })

  it("returns null rather than guessing when the cache is ambiguous", () => {
    // Cold start: balances hydrate before the wallet knows its token address. Two
    // canonical rows are indistinguishable, and picking one can surface a stale
    // balance indefinitely if initialization then fails.
    const stale = asset({ address: "0xstale", balance: 999 })
    const live = asset({ address: "0xlive", balance: 5 })

    expect(selectWalletAsset([stale, live], null)).toBeNull()
  })

  it("ignores assets that are not this token", () => {
    const eth = asset({ symbol: "ETH", address: "0xeth" })
    const live = asset({ address: "0xlive" })

    expect(selectWalletAsset([eth, live], null)).toBe(live)
    expect(selectWalletAsset([eth], null)).toBeNull()
  })

  it("returns null for an empty or missing list", () => {
    expect(selectWalletAsset([], "0xlive")).toBeNull()
    expect(selectWalletAsset(null, "0xlive")).toBeNull()
  })

  it("prefers the active address over an alias row under either identity", () => {
    // Parameterized because BOLD is simultaneously current and outgoing mid-rename;
    // the ambient identity alone cannot express "stale BOLD vs live DAI".
    const identity = { current: "DAI", legacy: ["BOLD"] }
    const staleBold = asset({ symbol: "BOLD", address: "0xstale", balance: 999 })
    const liveDai = asset({ symbol: "DAI", address: "0xlive", balance: 5 })

    expect(selectWalletAsset([staleBold, liveDai], "0xlive", identity)).toBe(liveDai)
    expect(selectWalletAsset([staleBold, liveDai], null, identity)).toBeNull()
  })
})

describe("canonicalTokenSymbol", () => {
  it("maps a legacy symbol onto the current one", () => {
    expect(canonicalTokenSymbol("USDC")).toBe("DAI")
    expect(canonicalTokenSymbol("BOLD")).toBe("DAI")
  })

  it("accepts a bare symbol string, which is all a bridge record carries", () => {
    expect(canonicalTokenSymbol("usdc")).toBe("DAI")
  })

  it("leaves the current symbol untouched", () => {
    expect(canonicalTokenSymbol("DAI")).toBe("DAI")
  })

  it("resolves the legacy display names the asset matcher already handles", () => {
    expect(canonicalTokenSymbol("ANY", { name: "USDC" })).toBe("DAI")
    expect(canonicalTokenSymbol("ANY", { name: "USD Coin" })).toBe("DAI")
  })

  it("passes through a symbol that is not this token", () => {
    expect(canonicalTokenSymbol("ETH")).toBe("ETH")
  })

  it("passes through undefined and empty input unchanged", () => {
    expect(canonicalTokenSymbol(undefined)).toBeUndefined()
    expect(canonicalTokenSymbol("")).toBe("")
  })
})

describe("canonicalizeTokenSymbolsInText", () => {
  const identity = { current: "DAI", legacy: ["BOLD", "USDC"] }

  it("rewrites a legacy symbol inside stored prose", () => {
    // Notification descriptions are persisted already-assembled and never
    // replaced, so this is the only point they can be corrected.
    expect(canonicalizeTokenSymbolsInText("4 BOLD sent to L1", identity)).toBe("4 DAI sent to L1")
  })

  it("rewrites every occurrence and every alias", () => {
    expect(canonicalizeTokenSymbolsInText("BOLD in, BOLD out, USDC too", identity)).toBe(
      "DAI in, DAI out, DAI too",
    )
  })

  it("matches whole words only, so unrelated text survives", () => {
    expect(canonicalizeTokenSymbolsInText("EMBOLDENED BOLDLY", identity)).toBe("EMBOLDENED BOLDLY")
  })

  it("leaves prose without a legacy symbol untouched", () => {
    expect(canonicalizeTokenSymbolsInText("4 DAI sent to L1", identity)).toBe("4 DAI sent to L1")
    expect(canonicalizeTokenSymbolsInText("", identity)).toBe("")
  })
})
