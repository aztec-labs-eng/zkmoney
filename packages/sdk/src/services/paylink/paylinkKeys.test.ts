import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import {
  deriveDeterministicPaylinkKeys,
  derivePaylinkKeys,
  reconstructPaylinkPublicKeys,
} from "./paylinkKeys.js"

// pnpm test src/services/paylink/paylinkKeys.test.ts

const MSK = Fr.fromString("0x1f2e3d4c5b6a798807162534435261708f9eadbccbdaeaf9081726354453627a")
const INIT_HASH = Fr.fromString(
  "0x0a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff0",
)

describe("deriveDeterministicPaylinkKeys", () => {
  it("is a pure function of (masterSecret, initHash)", async () => {
    const a = await deriveDeterministicPaylinkKeys(MSK, INIT_HASH)
    const b = await deriveDeterministicPaylinkKeys(MSK, INIT_HASH)

    expect(a.secretKey.toString()).toBe(b.secretKey.toString())
    expect(a.taggingSecret.toString()).toBe(b.taggingSecret.toString())
    expect(a.publicKeys.equals(b.publicKeys)).toBe(true)
  })

  it("gives every paylink its own secrets", async () => {
    const base = await deriveDeterministicPaylinkKeys(MSK, INIT_HASH)
    const otherLink = await deriveDeterministicPaylinkKeys(MSK, new Fr(INIT_HASH.toBigInt() + 1n))
    const otherCreator = await deriveDeterministicPaylinkKeys(
      new Fr(MSK.toBigInt() + 1n),
      INIT_HASH,
    )

    for (const other of [otherLink, otherCreator]) {
      expect(other.secretKey.toString()).not.toBe(base.secretKey.toString())
      expect(other.taggingSecret.toString()).not.toBe(base.taggingSecret.toString())
    }
  })

  // A shared separator would hand the tagging secret to anyone holding the link.
  it("separates the secret from the tagging secret", async () => {
    const { secretKey, taggingSecret } = await deriveDeterministicPaylinkKeys(MSK, INIT_HASH)
    expect(secretKey.toString()).not.toBe(taggingSecret.toString())
  })

  // The separators are frozen: changing one strands the refund path for every paylink already
  // created under it. These vectors are the fence.
  it("matches the pinned derivation vectors", async () => {
    const { secretKey, taggingSecret } = await deriveDeterministicPaylinkKeys(MSK, INIT_HASH)

    expect(secretKey.toString()).toMatchInlineSnapshot(
      `"0x21c7a04339737a051662e02e83673204744e62d97455f014d1e01ddc9cb066bb"`,
    )
    expect(taggingSecret.toString()).toMatchInlineSnapshot(
      `"0x0aeb0410f94da1e0ef2710aaf2fa29b8a0b95e5aed7e1c097400e8b89f58ef14"`,
    )
  })

  it("still lets a link-only claimer rebuild the address keys", async () => {
    const { secretKey, taggingPublicKey, publicKeys } = await deriveDeterministicPaylinkKeys(
      MSK,
      INIT_HASH,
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
