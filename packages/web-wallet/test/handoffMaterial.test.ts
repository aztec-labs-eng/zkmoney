/**
 * What the wallet adds to the shared hand-off store (`@obsidion/passkey-web`): a logout leaves the
 * material alone, and the field order the candidates are checked against is the wallet's `Fr`.
 */
import { Fr } from "@aztec/aztec.js/fields"
import {
  BN254_SCALAR_FIELD_ORDER,
  readHandoffMaterial,
  writeHandoffMaterial,
  type HandoffMaterial,
} from "@obsidion/passkey-web"
import { beforeEach, describe, expect, it } from "vitest"
import { clearActiveStorage } from "../src/platform/storage/activeStorage"

const material: HandoffMaterial = {
  v: 1,
  derivedAt: 1_700_000_000_000,
  rpId: "localhost",
  credentialId: "cred",
  pubkeyHex: `0x${"ab".repeat(64)}`,
  candidates: { first: `0x${"11".repeat(32)}` },
}

describe("hand-off material in the wallet", () => {
  beforeEach(() => localStorage.clear())

  it("a logout's pointer clear leaves it alone", async () => {
    await writeHandoffMaterial(material)
    clearActiveStorage()
    expect(readHandoffMaterial()).toEqual(material)
  })

  it("the field order is the wallet's Fr modulus", () => {
    const hex = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`
    expect(() => Fr.fromHexString(hex(BN254_SCALAR_FIELD_ORDER))).toThrow()
    expect(Fr.fromHexString(hex(BN254_SCALAR_FIELD_ORDER - 1n)).toBigInt()).toBe(
      BN254_SCALAR_FIELD_ORDER - 1n,
    )
  })
})
