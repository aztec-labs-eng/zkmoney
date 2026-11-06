// @vitest-environment node
/** A stored paylink is shared as its short link when it carries a seed, else as it was stored. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeLinkFragment, encodePaylinkInline, LinkKind } from "@obsidion/sdk"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { paylinkRowShareUrl } from "../../src/features/shortLinks"

const ORIGIN = "https://wallet.zk.money"
beforeEach(() => vi.stubGlobal("location", { origin: ORIGIN }))
afterEach(() => vi.unstubAllGlobals())

it("shares a seeded link as its short link, and one that does not decode as it is", () => {
  const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
  const seeded = `${ORIGIN}/link#${encodePaylinkInline({
    secret: Fr.random(),
    paylinkType: "paylinkDirect",
    classId: Fr.random(),
    chainId: 1,
    rollupVersion: 7,
    fallbackKeyHash: Fr.random(),
    seed,
  })}`
  const shared = paylinkRowShareUrl(seeded)
  expect(decodeLinkFragment(shared.slice(shared.indexOf("#") + 1))).toEqual({
    kind: LinkKind.Paylink,
    seed,
  })
  const garbled = `${ORIGIN}/link#not-a-paylink`
  expect(paylinkRowShareUrl(garbled)).toBe(garbled)
})
