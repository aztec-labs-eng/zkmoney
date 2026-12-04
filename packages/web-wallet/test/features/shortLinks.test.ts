// @vitest-environment node
// The codec's byte checks need one realm, which jsdom splits.
import { testErrors } from "../support/errors"
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeLinkFragment, encodePaylinkInline, LinkKind, Network } from "@obsidion/sdk"
import { testAnalytics } from "../support/analytics"

vi.stubGlobal("location", { origin: "https://wallet.zk.money" })

const { paylinkRowShareUrl } = await import("@obsidion/wallet-features/flows/shortLinks")
const { browserHost } = await import("../../src/app/browserHost")
const { currentSession } = await import("../../src/session/currentSession")
const { links } = browserHost(currentSession(), testAnalytics(), testErrors().report)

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
