// Shared vectors with zkmoney-card `packages/chain/test/keys.test.ts`: both repos derive the same Vault, owner hash,
// card auth key and card hash from one account secret.
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { cardAuthSeedOf, cardHashOf, vaultSecretsOf } from "../../../src/flows/card/cardKeys"

describe("card keys", () => {
  it("derives the shared vectors from account secret 12345", async () => {
    const s = await vaultSecretsOf(new Fr(12345n), 0)
    expect(s.vaultSecretKey.toString()).toBe(
      "0x1ea949debef6e9ed3b27adcf30458ba41a8a6c0a05b4b54f94f1fbddf7a4c634",
    )
    expect(s.ownerHash.toString()).toBe(
      "0x0815612751d534e4e868cd4228a6f5a7c2232647c2ca47cfc538fe5b10d0d7d1",
    )
    expect(s.pocketSalt.toString()).toBe(
      "0x2d6880ed5ef85e2f6d67a128bec5dd1ffb0b9e2e19de80a3f46e378442e9bd5c",
    )
    expect(Buffer.from(await cardAuthSeedOf(new Fr(12345n))).toString("hex")).toBe(
      "c8456c8ff787dee0d59c22bf88fc5836c1b90b39822412984f22ad9bd62a6221",
    )
    expect((await cardHashOf("card-abc")).toString()).toBe(
      "0x2ebc18ad7c7ee6bf49077063fe24903994d4a1e93ae0de5648d0896e5b0ae928",
    )
  })
})
