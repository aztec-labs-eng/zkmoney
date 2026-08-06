import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import {
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  reconstructPaylinkPublicKeys,
} from "./paylinkKeys.js"

// pnpm test src/services/paylink/paylinkKeys.test.ts

const MSK = Fr.fromString("0x1f2e3d4c5b6a798807162534435261708f9eadbccbdaeaf9081726354453627a")
const DAY = 20671
const N = 0

describe("deriveDeterministicPaylinkKeys", () => {
  it("is a pure function of (masterSecret, day, n)", async () => {
    const a = await deriveDeterministicPaylinkKeys(MSK, DAY, N)
    const b = await deriveDeterministicPaylinkKeys(MSK, DAY, N)

    expect(a.secretKey.toString()).toBe(b.secretKey.toString())
    expect(a.taggingSecret.toString()).toBe(b.taggingSecret.toString())
    expect(a.publicKeys.equals(b.publicKeys)).toBe(true)
  })

  it("gives every paylink its own secrets", async () => {
    const base = await deriveDeterministicPaylinkKeys(MSK, DAY, N)
    const nextSlot = await deriveDeterministicPaylinkKeys(MSK, DAY, N + 1)
    const nextDay = await deriveDeterministicPaylinkKeys(MSK, DAY + 1, N)
    const otherCreator = await deriveDeterministicPaylinkKeys(new Fr(MSK.toBigInt() + 1n), DAY, N)

    for (const other of [nextSlot, nextDay, otherCreator]) {
      expect(other.secretKey.toString()).not.toBe(base.secretKey.toString())
      expect(other.taggingSecret.toString()).not.toBe(base.taggingSecret.toString())
    }
  })

  // A shared separator would hand the tagging secret to anyone holding the link.
  it("separates the secret from the tagging secret", async () => {
    const { secretKey, taggingSecret } = await deriveDeterministicPaylinkKeys(MSK, DAY, N)
    expect(secretKey.toString()).not.toBe(taggingSecret.toString())
  })

  // The separators and the (masterSecret, day, n) preimage are frozen: changing either strands the
  // recovery scan for every paylink already created under them. These vectors are the fence.
  it("matches the pinned derivation vectors", async () => {
    const { secretKey, taggingSecret } = await deriveDeterministicPaylinkKeys(MSK, DAY, N)

    expect(secretKey.toString()).toMatchInlineSnapshot(
      `"0x005a3a42c801dda0ce0fee870c28bc5e3dfae0900d33fdb8f352079e91872e81"`,
    )
    expect(taggingSecret.toString()).toMatchInlineSnapshot(
      `"0x271adf1802a0a8cff406c697bd675bd3f6e1866a58a1ab07e01e1ab49222e8f7"`,
    )
  })

  it("still lets a link-only claimer rebuild the address keys", async () => {
    const { secretKey, taggingPublicKey, publicKeys } = await deriveDeterministicPaylinkKeys(
      MSK,
      DAY,
      N,
    )

    // `secret` + `taggingPublicKey` is exactly what the share link carries.
    const fromLink = await reconstructPaylinkPublicKeys(secretKey, taggingPublicKey)
    expect(fromLink.equals(publicKeys)).toBe(true)
  })
})

describe("derivePaylinkKeys", () => {
  it("stays random when no secrets are supplied", async () => {
    const a = await derivePaylinkKeys()
    const b = await derivePaylinkKeys()

    expect(a.secretKey.toString()).not.toBe(b.secretKey.toString())
    expect(a.secretKey.toString()).not.toBe(a.taggingSecret.toString())
    expect(a.taggingSecret.toString()).not.toBe(b.taggingSecret.toString())
  })
})
