/**
 * The pinned vkey must stay byte-identical to the one the circuit's committed proof fixture was
 * produced against. ClaimFPC hashes it into immutable config, so a drifted pin is unrecoverable
 * without a redeploy — and it fails silently, as "every broadcast rejected", not as a build error.
 */
import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { describe, expect, it } from "vitest"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import {
  SIPA_RESOLUTION_VKEY_FIELD_COUNT,
  computeSipaResolutionVkeyHash,
  getSipaResolutionVkey,
  toOnChainSipaResolutionProof,
} from "../../src/services/sipaResolutionVkey.js"
import { Fr } from "@aztec/aztec.js/fields"

const VK_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/circuits/sipa_user_resolution/target/vk/vk",
)

describe("sipa_user_resolution vkey", () => {
  it("matches the vk the circuit's committed proof fixture was generated against", () => {
    const onDisk = readFileSync(VK_FILE)
    const pinned = Buffer.concat(getSipaResolutionVkey().map((f) => f.toBuffer()))
    expect(pinned.equals(onDisk)).toBe(true)
  })

  it("decodes to the field count the FPC entrypoint takes", () => {
    const vkey = getSipaResolutionVkey()
    expect(vkey).toHaveLength(SIPA_RESOLUTION_VKEY_FIELD_COUNT)
    expect(vkey.some((f) => !f.isZero())).toBe(true)
  })

  it("hashes with poseidon2 — the value pinned as sipa_vkey_hash", async () => {
    expect((await computeSipaResolutionVkeyHash()).toString()).toBe(
      (await poseidon2Hash(getSipaResolutionVkey())).toString(),
    )
  })

  it("trims a longer bb.js proof to the on-chain size and rejects a short one", () => {
    const long = Array.from({ length: 500 }, (_, i) => new Fr(BigInt(i + 1)))
    expect(toOnChainSipaResolutionProof(long)).toHaveLength(458)
    expect(() => toOnChainSipaResolutionProof(long.slice(0, 457))).toThrow(/too short/)
  })
})
