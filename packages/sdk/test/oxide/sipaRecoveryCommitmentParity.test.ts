/**
 * Drift sentinel for the `deriveRecoveryCommitment` mirror in `sipaIntents.ts`.
 *
 * The wallet cannot import oxide's own implementation from bundled code — `@oxide/resolver-lib`'s
 * `resolution.js` sits beside a native secp256k1 binding that Metro cannot carry. A test runs under
 * node, so it can import both and hold them to the same output. If this fails, the mirror is wrong
 * and every SIPA address derived from it points somewhere nobody can recover.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { EthAddress } from "@aztec/foundation/eth-address"
import { deriveRecoveryCommitment as oxideDerive } from "@oxide/resolver-lib/resolution.js"
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { deriveRecoveryCommitment } from "../../src/services/sipaIntents.js"

const ACCOUNTS: Address[] = [
  "0x0000000000000000000000000000000000000000",
  "0x1111111111111111111111111111111111111111",
  "0xffffffffffffffffffffffffffffffffffffffff",
]

const SALTS = [Fr.ZERO, new Fr(1n), new Fr(0xdeadbeefn), Fr.MAX_FIELD_VALUE]

describe("deriveRecoveryCommitment", () => {
  it("matches oxide's derivation on every salt/account pair", () => {
    for (const salt of SALTS) {
      for (const account of ACCOUNTS) {
        const mine = deriveRecoveryCommitment(salt.toString() as Hex, account)
        const theirs = oxideDerive(salt, EthAddress.fromString(account))
        expect(mine).toBe(theirs.toString())
      }
    }
  })

  it("leaves the top byte zero so the commitment fits one Field", () => {
    for (const account of ACCOUNTS) {
      const commitment = deriveRecoveryCommitment(new Fr(7n).toString() as Hex, account)
      expect(commitment.slice(0, 4)).toBe("0x00")
      expect(Fr.fromString(commitment).toString()).toBe(commitment)
    }
  })
})
