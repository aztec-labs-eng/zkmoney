import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { alphaKeyCommitment } from "../../src/obsidion/alpha/account/alphaKeyCommitment.js"
import { WebAuthnAlphaAuthProvider } from "../../src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { PASSKEY_SET_INDEX } from "../../src/utils/constants.js"
import { pubkeyHexOf } from "../../src/obsidion/alpha/account/alphaKeyCommitment.js"
import { computePasskeySetImmutablesHash } from "@oxide/oxide-lib/account_address.js"

const x = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1))
const y = Buffer.from(Array.from({ length: 32 }, (_, i) => 0xff - i))
const signed = (size = 319) => ({
  signature: new Uint8Array(64),
  authenticatorData: new Uint8Array(37),
  clientDataJSON: new Uint8Array(size),
})

describe("the singleton passkey set", () => {
  it("matches the Noir address commitment vector", async () => {
    expect((await alphaKeyCommitment(Buffer.concat([x, y]).toString("hex"))).toString()).toBe(
      "0x2b26bbaa93a12de1cf583828e2668c7f889da325cf98385e66390859a1c14d6b",
    )
  })

  it("puts the account's committed set after the client-data window in both witnesses", async () => {
    for (const auth of [
      new WebAuthnAlphaAuthProvider(x, y, async () => signed()),
      new EcdsaK256AlphaAuthProvider(new Fr(7).toBuffer()),
    ]) {
      const witness = await auth.createAuthWit(new Fr(9))
      const slots = witness.witness.slice(PASSKEY_SET_INDEX, PASSKEY_SET_INDEX + 8)
      expect(slots).toHaveLength(8)
      expect(slots.filter((slot) => !slot.isZero())).toHaveLength(1)
      expect((await computePasskeySetImmutablesHash(slots)).toString()).toBe(
        (await alphaKeyCommitment(await pubkeyHexOf(auth))).toString(),
      )
    }
  })

  it("rejects client data that overlaps the passkey slots", async () => {
    const auth = new WebAuthnAlphaAuthProvider(x, y, async () => signed(320))
    await expect(auth.createAuthWit(new Fr(9))).rejects.toThrow(/319-byte witness window/)
  })
})
