/** Where the bridge entry's withdraw flow opens. */
import { describe, expect, it } from "vitest"
import { firstWithdrawNetwork } from "../../src/withdraw/firstWithdrawNetwork"

const ETHEREUM = 1
const BASE = 8453
const ARBITRUM = 42161
const networks = [{ chainId: ETHEREUM }, { chainId: BASE }, { chainId: ARBITRUM }]

describe("firstWithdrawNetwork", () => {
  it.each([
    ["the network last picked, while offered", ARBITRUM, ARBITRUM],
    ["Ethereum when it was the last pick", ETHEREUM, ETHEREUM],
    ["Ethereum when the last pick is no longer offered", 10, ETHEREUM],
    ["Ethereum when nothing was picked", undefined, ETHEREUM],
  ])("opens on %s", (_, lastNetwork, expected) => {
    expect(firstWithdrawNetwork({ networks, l1ChainId: ETHEREUM, lastNetwork })).toBe(expected)
  })
})
