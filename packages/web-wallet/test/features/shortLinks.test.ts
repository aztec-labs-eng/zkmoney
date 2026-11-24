// @vitest-environment node
// The codec's byte checks need one realm, which jsdom splits.
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeLinkFragment, encodePaylinkInline, LinkKind, Network } from "@obsidion/sdk"

vi.stubGlobal("location", { origin: "https://wallet.zk.money" })

const { paylinkRowShareUrl, shortDonationUrl } = await import(
  "@obsidion/wallet-features/flows/shortLinks"
)
const { browserHost } = await import("../../src/app/browserHost")
const { donationCardOriginFor } = await import("../../src/config/features")
const { links } = browserHost()

const params = {
  secret: Fr.random(),
  paylinkType: "paylinkDirect",
  classId: Fr.random(),
  chainId: 1,
  rollupVersion: 7,
  fallbackKeyHash: Fr.random(),
}

describe("paylinkRowShareUrl", () => {
  it("shares a stored full link that carries a seed as its short link", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    const stored = `${location.origin}/link#${encodePaylinkInline({ ...params, seed })}`
    const shared = paylinkRowShareUrl(links, stored, Network.MAINNET)
    expect(shared.startsWith(`${location.origin}/link#`)).toBe(true)
    expect(decodeLinkFragment(shared.slice(shared.indexOf("#") + 1))).toEqual({
      kind: LinkKind.Paylink,
      seed,
    })
  })

  it("shares a stored link made before short links as it is", () => {
    const stored = `${location.origin}/link#${encodePaylinkInline(params)}`
    expect(paylinkRowShareUrl(links, stored, Network.MAINNET)).toBe(stored)
  })
})

describe("shortDonationUrl", () => {
  it("puts the donation kind and seed in the card host's /d/ path, where crawlers read it", () => {
    const seed = Uint8Array.from({ length: 16 }, (_, i) => 15 - i)
    const cardOrigin = donationCardOriginFor("4503")
    const url = new URL(shortDonationUrl(cardOrigin, seed))
    expect(url.origin).toBe(cardOrigin)
    expect(url.origin).not.toBe(location.origin)
    expect(url.hash).toBe("")
    expect(url.pathname.startsWith("/d/")).toBe(true)
    expect(decodeLinkFragment(url.pathname.slice(3))).toEqual({ kind: LinkKind.Donation, seed })
  })

  it("shares on production's card host unless a PR preview names its own", () => {
    expect(donationCardOriginFor(undefined)).toBe("https://download.zk.money")
    expect(donationCardOriginFor("4503")).toBe(
      "https://desktop-download-web-pr-4503-zkpassport.vercel.app",
    )
  })
})
