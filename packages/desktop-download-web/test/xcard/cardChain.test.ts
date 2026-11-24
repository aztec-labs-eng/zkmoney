import { describe, expect, it } from "vitest"
import { l1LogWindow, l1RpcUrl, profileUrl } from "../../src/xcard/cardConfig"
import { decodeLinkFragment, LinkKind } from "@obsidion/sdk/donation"
import { parseDollars, wholeDollars } from "../../src/xcard/donateAmount"

describe("the card's chain reads", () => {
  it("defaults to production", () => {
    expect(profileUrl({})).toBe("https://cdn.zk.money/profiles/v6/current.json")
    expect(l1RpcUrl({})).toBe("https://mainnet.gateway.tenderly.co")
  })

  it("reads a million blocks at once from the default gateway, and the SDK's window elsewhere", () => {
    expect(l1LogWindow({})).toBe(1_000_000n)
    expect(l1RpcUrl({ VITE_XCARD_L1_RPC_URL: "https://rpc.example" })).toBe("https://rpc.example")
    expect(l1LogWindow({ VITE_XCARD_L1_RPC_URL: "https://rpc.example" })).toBeUndefined()
  })

  it("decodes a donation code to its seed", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i + 1)
    const code = btoa(String.fromCharCode(LinkKind.Donation, ...seed))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
    expect(decodeLinkFragment(code)).toEqual({ kind: LinkKind.Donation, seed })
    expect(decodeLinkFragment(code.slice(1))).toBeUndefined()
    expect(decodeLinkFragment(`${code}!`)).toBeUndefined()
  })

  it("takes whole positive dollars, rounding base units down", () => {
    expect(parseDollars("50")).toBe(50)
    for (const text of ["", "0", "-5", "5.5", "1e3", "1234567890", null]) {
      expect(parseDollars(text)).toBeUndefined()
    }
    expect(wholeDollars(5_166_999_999n, 6)).toBe(5_166)
  })
})
