import { describe, expect, it } from "vitest"
import { getAddress, isAddress } from "viem"
import { ETHEREUM, ETHEREUM_CHAIN_ID, SOURCE_CHAINS } from "../src/config/chains"
import { offeredTokens, railFor } from "../src/lib/route"

describe("source chains", () => {
  it("have unique ids, keys and CCTP domains", () => {
    const ids = SOURCE_CHAINS.map((c) => c.id)
    const keys = SOURCE_CHAINS.map((c) => c.key)
    const domains = SOURCE_CHAINS.map((c) => c.cctpDomain).filter((d) => d !== undefined)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(keys).size).toBe(keys.length)
    expect(new Set(domains).size).toBe(domains.length)
  })

  it("carry checksummed token addresses", () => {
    for (const c of SOURCE_CHAINS) {
      for (const addr of [c.usdc, c.usdt, c.dai]) {
        if (!addr) continue
        expect(isAddress(addr), `${c.key} ${addr}`).toBe(true)
        expect(getAddress(addr), `${c.key} ${addr} checksum`).toBe(addr)
      }
    }
  })

  it("put Ethereum first, as domain 0, with all three tokens", () => {
    expect(ETHEREUM.id).toBe(ETHEREUM_CHAIN_ID)
    expect(ETHEREUM.cctpDomain).toBe(0)
    expect(offeredTokens(ETHEREUM)).toEqual(["USDC", "USDT", "DAI"])
  })

  it("offer USDC alone off Ethereum, over CCTP", () => {
    for (const c of SOURCE_CHAINS) {
      if (c.id === ETHEREUM_CHAIN_ID) continue
      expect(offeredTokens(c), c.key).toEqual(["USDC"])
      expect(railFor(c, "USDC"), c.key).toBe("cctp")
      expect(railFor(c, "USDT"), c.key).toBeNull()
      expect(railFor(c, "DAI"), c.key).toBeNull()
    }
    expect(railFor(ETHEREUM, "USDT")).toBe("direct")
  })
})
