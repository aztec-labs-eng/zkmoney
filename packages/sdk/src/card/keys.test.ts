import { Fr } from "@aztec-labs/aztec.js/fields"
import { ed25519 } from "@noble/curves/ed25519"
import { describe, expect, it } from "vitest"
import { deriveCardAuth, deriveCardVault } from "./keys.js"

describe("card derivation v1", () => {
  it("recovers the same Vault from the MSK and index independently of auth rotation", () => {
    const original = deriveCardVault(new Fr(42), 7n)
    expect(deriveCardVault(new Fr(42), 7n)).toEqual(original)
    expect(original.secret.toString()).toBe(
      "0x00bacff2950d1598f6bf51329b88ad9af7bc99d55d166b4d634c20b84e38b3c5",
    )
    expect(original.salt.toString()).toBe(
      "0x00d8e96534bec33af6b38e61961afc0311b64d26981c805c74760608ae8dcf3d",
    )
    expect(original.secret.equals(original.salt)).toBe(false)
    expect(deriveCardVault(new Fr(42), 8n).secret.equals(original.secret)).toBe(false)
    const initial = deriveCardAuth(new Fr(42), { profile: "initial_v1" })
    const rotated = deriveCardAuth(new Fr(42), {
      profile: "rotated_v2",
      salt: new Uint8Array(32).fill(8),
    })
    expect(Buffer.from(initial.publicKey).toString("hex")).toBe(
      "1de81453bc7689c1afe45603ab6ba01609bd34cbddfc13f48b25839e01bda73c",
    )
    expect(Buffer.from(rotated.publicKey).toString("hex")).toBe(
      "b8d06262fa0e5a57652a4fbded808aa36a5b7f771bc261bfa673d7ad71fea49d",
    )
    expect(rotated.publicKey).not.toEqual(initial.publicKey)
    const bytes = new Uint8Array([1, 2, 3])
    expect(ed25519.verify(rotated.sign(bytes), bytes, rotated.publicKey)).toBe(true)
    expect(ed25519.verify(initial.sign(bytes), bytes, rotated.publicKey)).toBe(false)
    initial.destroy()
    rotated.destroy()
  })
  it.each([-1n, 0x10000000000000000n])("rejects an index outside uint64: %s", (index) => {
    expect(() => deriveCardVault(new Fr(42), index)).toThrow("Invalid CardVault index")
  })
})
