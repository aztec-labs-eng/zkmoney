import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { betTermsHash, deriveBetSecrets } from "../../../src/services/doubler/doublerBets.js"

const MASTER = new Fr(7n)
const GAME = AztecAddress.fromBigIntUnsafe(0x1234n)
const OWNER = AztecAddress.fromBigIntUnsafe(0x5678n)
const TOKEN = AztecAddress.fromBigIntUnsafe(0x9abcn)

describe("doubler bet derivation", () => {
  // Pinned: a change here moves every bet account, and funds left on the old ones are no longer found.
  it("keeps the bet secret, blinding and terms hash", async () => {
    const { secret, blinding } = await deriveBetSecrets(MASTER, GAME, 3n)
    expect(secret.toString()).toBe(
      "0x19d7b4f816b24fccbdf8721e90e3211e92a13d36ee39b87e139f173c219b3dfb",
    )
    expect(blinding.toString()).toBe(
      "0x0363bd7404431fca24ddf7f0fc4e33b460d994374aa0cfcda62056051a5f4760",
    )
    const terms = { owner: OWNER, game: GAME, token: TOKEN, pot: 100n, heads: true, blinding }
    expect((await betTermsHash(terms)).toString()).toBe(
      "0x0f414feab12e6761f09e4be70c975170150cc2433e71c658e7468aa635a0ec3b",
    )
  })

  it("gives each flip and each game its own secrets", async () => {
    const base = await deriveBetSecrets(MASTER, GAME, 3n)
    const others = await Promise.all([
      deriveBetSecrets(MASTER, GAME, 4n),
      deriveBetSecrets(MASTER, AztecAddress.fromBigIntUnsafe(0x1235n), 3n),
      deriveBetSecrets(new Fr(8n), GAME, 3n),
    ])
    for (const other of others) {
      expect(other.secret.equals(base.secret)).toBe(false)
      expect(other.blinding.equals(base.blinding)).toBe(false)
    }
    expect(base.secret.equals(base.blinding)).toBe(false)
  })

  it("moves the terms hash with the pot and the call", async () => {
    const { blinding } = await deriveBetSecrets(MASTER, GAME, 3n)
    const terms = { owner: OWNER, game: GAME, token: TOKEN, pot: 100n, heads: true, blinding }
    const hash = await betTermsHash(terms)
    expect((await betTermsHash({ ...terms, heads: false })).equals(hash)).toBe(false)
    expect((await betTermsHash({ ...terms, pot: 200n })).equals(hash)).toBe(false)
  })
})
