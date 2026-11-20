import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { deriveBetSecrets } from "../../../src/services/doubler/doublerBets.js"
import {
  deriveLongShotBetSecrets,
  longShotBetTermsHash,
} from "../../../src/services/longShot/longShotBets.js"

const MASTER = new Fr(7n)
const GAME = AztecAddress.fromBigIntUnsafe(0x1234n)
const OWNER = AztecAddress.fromBigIntUnsafe(0x5678n)
const TOKEN = AztecAddress.fromBigIntUnsafe(0x9abcn)

describe("Long shot bet derivation", () => {
  // Pinned: a change here moves every bet account, and funds left on the old ones are no longer found. The terms hash
  // is the one long_shot_bet's `the_terms_hash_matches_the_sdk` test pins.
  it("keeps the bet secret, blinding and terms hash", async () => {
    const { secret, blinding } = await deriveLongShotBetSecrets(MASTER, GAME, 3n)
    expect(secret.toString()).toBe(
      "0x1526476f4ab0a7ce8f031eefde101a5c501d5e7bc2d67dff4b2157f6c3850487",
    )
    expect(blinding.toString()).toBe(
      "0x160d5269c0d731010afb9844b2af57b4343d4fad35204541c7cc48ed6d993b49",
    )
    const terms = {
      owner: OWNER,
      game: GAME,
      token: TOKEN,
      pot: 1000n,
      stake: 17n,
      prize: 1000n,
      blinding: new Fr(0xb11dn),
    }
    expect((await longShotBetTermsHash(terms)).toString()).toBe(
      "0x1a1ff9aa6859ec5fed6c76ab360e14c7c07d68550f1882d0df0a3e6e6dbd2c17",
    )
  })

  it("never derives a doubler bet account's secrets", async () => {
    const longShot = await deriveLongShotBetSecrets(MASTER, GAME, 3n)
    const doubler = await deriveBetSecrets(MASTER, GAME, 3n)
    expect(longShot.secret.equals(doubler.secret)).toBe(false)
    expect(longShot.blinding.equals(doubler.blinding)).toBe(false)
  })

  it("gives each bet and each game its own secrets", async () => {
    const base = await deriveLongShotBetSecrets(MASTER, GAME, 3n)
    const others = await Promise.all([
      deriveLongShotBetSecrets(MASTER, GAME, 4n),
      deriveLongShotBetSecrets(MASTER, AztecAddress.fromBigIntUnsafe(0x1235n), 3n),
      deriveLongShotBetSecrets(new Fr(8n), GAME, 3n),
    ])
    for (const other of others) {
      expect(other.secret.equals(base.secret)).toBe(false)
      expect(other.blinding.equals(base.blinding)).toBe(false)
    }
  })

  it("moves the terms hash with the pot, stake, and prize, so a bet plays only its own odds", async () => {
    const terms = {
      owner: OWNER,
      game: GAME,
      token: TOKEN,
      pot: 1000n,
      stake: 17n,
      prize: 1000n,
      blinding: new Fr(1n),
    }
    const hash = await longShotBetTermsHash(terms)
    expect((await longShotBetTermsHash({ ...terms, stake: 16n })).equals(hash)).toBe(false)
    expect((await longShotBetTermsHash({ ...terms, pot: 1001n })).equals(hash)).toBe(false)
    expect((await longShotBetTermsHash({ ...terms, prize: 999n })).equals(hash)).toBe(false)
  })
})
