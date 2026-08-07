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

  it("rejects a day that isn't an epoch-day index", async () => {
    for (const bad of [Date.now(), Math.floor(Date.now() / 1000), 6082026, -1, 1.5]) {
      await expect(deriveDeterministicPaylinkKeys(MSK, bad, N)).rejects.toThrow(/epoch-day/)
    }
  })

  // A shared separator would hand the tagging secret to anyone holding the link.
  it("separates the secret from the tagging secret", async () => {
    const { secretKey, taggingSecret } = await deriveDeterministicPaylinkKeys(MSK, DAY, N)
    expect(secretKey.toString()).not.toBe(taggingSecret.toString())
  })
})
