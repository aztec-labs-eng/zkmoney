import { describe, expect, it } from "vitest"
import { addressExplorer } from "../../src/lib/explorer"

const ADDRESS = `0x${"dd".repeat(20)}`

describe("addressExplorer", () => {
  it.each([
    [1, "https://etherscan.io"],
    [8453, "https://basescan.org"],
    [4326, "https://mega.etherscan.io"],
    [4217, "https://tempo.com/explorer"],
  ])("links chain %i's address page on %s", (chainId, origin) => {
    expect(addressExplorer(chainId, ADDRESS)?.url).toBe(`${origin}/address/${ADDRESS}`)
  })

  it("has no link on a chain without a public explorer", () => {
    expect(addressExplorer(31337, ADDRESS)).toBeNull()
  })
})
