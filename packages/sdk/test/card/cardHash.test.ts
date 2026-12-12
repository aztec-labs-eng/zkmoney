import { createHash } from "node:crypto"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { describe, expect, it } from "vitest"
import { cardHash, providerCardIdOf } from "../../src/card/cardHash.js"

describe("card hash", () => {
  // The zkmoney-card e2e builds the hash this way (e2e/src/card/flow.ts), with node's crypto.
  it("matches the e2e's card hash", async () => {
    const salt = new Fr(99n)
    const id = new Fr(
      BigInt(`0x${createHash("sha256").update("abc-1").digest("hex").slice(0, 62)}`),
    )
    const expected = await poseidon2Hash([new Fr(1n), id, salt])
    expect((await cardHash("abc-1", salt)).toString()).toBe(expected.toString())
  })

  it("gives each card and each salt its own hash", async () => {
    const a = await cardHash("abc-1", new Fr(1n))
    expect((await cardHash("abc-2", new Fr(1n))).toString()).not.toBe(a.toString())
    expect((await cardHash("abc-1", new Fr(2n))).toString()).not.toBe(a.toString())
  })

  it("names the provider card by the Card API's card ID", () => {
    expect(providerCardIdOf("card_abc-1")).toBe("abc-1")
  })
})
