/**
 * What the bridge-in sheet says about the wallet's prompts: the list a send makes, what the review
 * says before it, and the callout for the one open now.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { bridgePrompts } from "../../../src/flows/deposit/bridgeChains"
import { bridgePromptLine, bridgePromptsLine } from "../../../src/flows/deposit/bridgeInQuoteView"

const BASE = 8453
const tx = { chainId: BASE, to: `0x${"c1".repeat(20)}` as Address, data: "0x" as Hex }
const approving = { txs: [tx, tx] }
const sending = { txs: [tx] }
const names = { network: "Base", coin: "USDC" }

describe("bridgePrompts", () => {
  it.each([
    ["a wallet elsewhere and a quote with an approval", 1, approving, ["switch", "allow", "send"]],
    ["a wallet on the origin and a quote with an approval", BASE, approving, ["allow", "send"]],
    ["a wallet elsewhere and no approval", 1, sending, ["switch", "send"]],
    ["a wallet on the origin and no approval", BASE, sending, ["send"]],
    ["a wallet whose chain is unknown", null, sending, ["switch", "send"]],
  ] as const)("lists %s", (_, chain, quote, prompts) => {
    expect(bridgePrompts(chain, BASE, quote)).toEqual(prompts)
  })
})

describe("bridgePromptsLine", () => {
  it.each([
    [
      ["switch", "allow", "send"],
      "Your wallet will ask 3 times: switch to Base, allow USDC, then send.",
    ],
    [["allow", "send"], "Your wallet will ask twice: allow USDC, then send."],
    [["switch", "send"], "Your wallet will ask twice: switch to Base, then send."],
    [["send"], "Your wallet will ask once, to send."],
    [["allow", "allow", "send"], "Your wallet will ask 3 times: allow USDC, then send."],
  ] as const)("says %j as %s", (prompts, line) => {
    expect(bridgePromptsLine([...prompts], names)).toBe(line)
  })
})

describe("bridgePromptLine", () => {
  it.each([
    [{ step: "switch", at: 1, of: 3 }, "Switch to Base in your wallet (1 of 3)"],
    [{ step: "allow", at: 2, of: 3 }, "Allow USDC in your wallet (2 of 3)"],
    [{ step: "send", at: 3, of: 3 }, "Confirm the send in your wallet (3 of 3)"],
    [{ step: "send", at: 1, of: 1 }, "Confirm the send in your wallet"],
  ] as const)("names %j", (prompt, line) => {
    expect(bridgePromptLine(prompt, names)).toBe(line)
  })
})
