import { describe, expect, it } from "vitest"
import { l1RpcUrl, profileUrl, walletOrigin } from "../../src/xcard/cardConfig"
import { decodeLinkFragment, LinkKind } from "../../src/xcard/donationSdk"
import { parseDollars, wholeDollars } from "../../src/xcard/donateAmount"

describe("the card's chain reads", () => {
  it("defaults to production and takes a PR build's wallet preview", () => {
    expect(walletOrigin({})).toBe("https://wallet.zk.money")
    expect(walletOrigin({ XCARD_PR_NUMBER: "2796" })).toBe(
      "https://wallet-pr-2796.preview.zk.money",
    )
    expect(walletOrigin({ VERCEL_GIT_PULL_REQUEST_ID: "9" })).toBe(
      "https://wallet-pr-9.preview.zk.money",
    )
    expect(walletOrigin({ XCARD_PR_NUMBER: "9; x" })).toBe("https://wallet.zk.money")
    expect(walletOrigin({ VITE_XCARD_WALLET_ORIGIN: "https://w.example/" })).toBe(
      "https://w.example",
    )
    expect(profileUrl({})).toBe("https://cdn.zk.money/profiles/v6/current.json")
    expect(l1RpcUrl({})).toBe("https://mainnet.gateway.tenderly.co")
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
