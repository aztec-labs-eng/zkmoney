import { readFileSync } from "fs"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { CONTRACT_SERVICE_VERSION } from "../../core/src/constants/index.js"
import {
  DriftError,
  assertHexAddress,
  checkManifestToken,
  checkOxideEntryHash,
  checkVkeyHash,
  resolveStagingOxidePointer,
  sameAddress,
} from "../scripts/check-paylink-freshness.js"
import {
  ENTRY_HASH_SENTINEL,
  OxideEntryShapeError,
  canonicalizeOxideEntry,
  oxideEntryHash,
} from "../config-service/src/oxideEntryHash.js"

const TOKEN = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"
// Full-width (64-nibble) variant — assertHexAddress enforces full-width
// addresses, so the "moved" fixture must stay well-formed to exercise the
// drift path rather than the malformed-input path.
const TOKEN_MOVED = TOKEN.slice(0, -1) + "8"

// Keyed by the live constant so a CONTRACT_SERVICE_VERSION bump keeps the
// fixtures valid automatically (the lookup contract itself is pinned by the
// version-key-miss test below).
const registry = {
  [CONTRACT_SERVICE_VERSION]: {
    assertedToken: { address: { testnet: TOKEN, mainnet: "", sandbox: "" } },
  },
}

describe("sameAddress / assertHexAddress", () => {
  it("treats case and leading-zero padding as equal", () => {
    expect(sameAddress("0x0C63", "0x0c63")).toBe(true)
    expect(sameAddress("0x00ff", "0xff")).toBe(true)
    expect(sameAddress("0x01", "0x02")).toBe(false)
  })

  it("rejects empty, non-hex, and short values before any comparison", () => {
    expect(() => assertHexAddress("", "slot")).toThrow(DriftError)
    expect(() => assertHexAddress("not-hex", "slot")).toThrow(DriftError)
    expect(() => assertHexAddress(undefined, "slot")).toThrow(DriftError)
    expect(() => assertHexAddress("0x", "slot")).toThrow(DriftError)
    // Full-width only — every producer emits 64 nibbles; shorter is malformed
    // input, not a comparison candidate.
    expect(() => assertHexAddress("0x1", "slot")).toThrow(DriftError)
    expect(assertHexAddress(TOKEN, "slot")).toBe(TOKEN)
  })

  it("sameAddress raises DriftError (not a bare SyntaxError) on invalid input", () => {
    expect(() => sameAddress("not-hex", "0x01")).toThrow(DriftError)
  })
})

describe("resolveStagingOxidePointer (Check B pointer source)", () => {
  const doc = {
    current: "0.0.2",
    versions: {
      "0.0.1": { oxide: { manifestUrl: "https://manifests.test/old.json", stack: "v4" } },
      "0.0.2": { oxide: { manifestUrl: "https://manifests.test/staging.json", stack: "v5" } },
    },
  }

  it("resolves manifestUrl + stack from the version `current` names", () => {
    expect(resolveStagingOxidePointer(doc)).toEqual({
      liveId: "0.0.2",
      manifestUrl: "https://manifests.test/staging.json",
      stack: "v5",
    })
  })

  it("follows current, not the greatest id", () => {
    expect(
      resolveStagingOxidePointer({
        current: "0.0.9",
        versions: {
          "0.0.9": { oxide: { manifestUrl: "https://manifests.test/nine.json", stack: "v4" } },
          "0.1.0": { oxide: { manifestUrl: "https://manifests.test/ten.json", stack: "v5" } },
        },
      }).manifestUrl,
    ).toBe("https://manifests.test/nine.json")
  })

  it("carries the recorded entry fingerprint when the pinned version has one", () => {
    const hash = "0x" + "ab".repeat(32)
    expect(
      resolveStagingOxidePointer({
        current: "0.0.1",
        versions: {
          "0.0.1": {
            oxide: {
              manifestUrl: "https://manifests.test/m.json",
              stack: "v5",
              expectedEntryHash: hash,
            },
          },
        },
      }).expectedEntryHash,
    ).toBe(hash)
  })

  it("rejects version ids the schema would reject, rather than resolving through them", () => {
    for (const bad of ["v1", "0.0.03", "00.1.0", "0.0.3-rc.1", "garbage", "0.0"]) {
      expect(() =>
        resolveStagingOxidePointer({
          current: bad,
          versions: { [bad]: { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } } },
        }),
      ).toThrow(DriftError)
    }
    // One malformed key alongside valid ones is still malformed — it may be the live one.
    expect(() =>
      resolveStagingOxidePointer({
        current: "0.0.1",
        versions: {
          "0.0.1": { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } },
          "0.0.01": { oxide: { manifestUrl: "https://x.test/other.json", stack: "v5" } },
        },
      }),
    ).toThrow(DriftError)
    expect(() => resolveStagingOxidePointer({ current: "0.0.1", versions: [] })).toThrow(DriftError)
  })

  it("raises DriftError on a malformed profile, never an incidental TypeError", () => {
    expect(() => resolveStagingOxidePointer({})).toThrow(DriftError)
    expect(() => resolveStagingOxidePointer({ current: "0.0.1", versions: {} })).toThrow(DriftError)
    // No current, and a current naming a version the document does not carry.
    expect(() =>
      resolveStagingOxidePointer({
        versions: { "0.0.1": { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } } },
      }),
    ).toThrow(/current/)
    expect(() =>
      resolveStagingOxidePointer({
        current: "0.0.9",
        versions: { "0.0.1": { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } } },
      }),
    ).toThrow(/0\.0\.9/)
    expect(() =>
      resolveStagingOxidePointer({
        current: "0.0.1",
        versions: { "0.0.1": { oxide: { manifestUrl: "", stack: "v5" } } },
      }),
    ).toThrow(DriftError)
    expect(() =>
      resolveStagingOxidePointer({
        current: "0.0.1",
        versions: {
          "0.0.1": { oxide: { manifestUrl: "https://manifests.test/x.json", stack: "" } },
        },
      }),
    ).toThrow(DriftError)
  })

  it("resolves the committed staging profile", () => {
    const committed = JSON.parse(
      readFileSync(new URL("../config-service/profiles/staging-v5.json", import.meta.url), "utf-8"),
    )
    const pointer = resolveStagingOxidePointer(committed)
    expect(pointer.manifestUrl).toMatch(/^https:\/\//)
    expect(pointer.stack.length).toBeGreaterThan(0)
    expect(pointer.liveId).toBe(committed.current)
  })
})

describe("checkVkeyHash (Check D)", () => {
  // Two arbitrary 32-byte big-endian fields → a 64-byte vk buffer. The real vk
  // is 115 fields; the hashing logic is length-agnostic, so a 2-field stand-in
  // exercises the same parse → Poseidon2 → compare path without bundling a
  // 3680-byte fixture.
  const vkBuffer = Buffer.concat([
    Buffer.from("11".repeat(32), "hex"),
    Buffer.from("22".repeat(32), "hex"),
  ])

  // Mirrors checkVkeyHash's own parse so the fixture's "fresh" constant is
  // derived the same way deploy.ts derives ZKJWT_VKEY_HASH from the circuit vk.
  async function hashOf(buf: Buffer): Promise<string> {
    const { poseidon2Hash } = await import("@aztec/foundation/crypto/poseidon")
    const fields: Fr[] = []
    for (let i = 0; i < buf.length; i += 32) fields.push(Fr.fromBuffer(buf.subarray(i, i + 32)))
    return (await poseidon2Hash(fields)).toString()
  }

  it("passes when the constant matches the hash of the committed vk fields", async () => {
    expect(await checkVkeyHash({ vkBuffer, expected: await hashOf(vkBuffer) })).toEqual([])
  })

  it("reports Check D drift when the constant no longer matches the vk", async () => {
    // A different field set (extra zero field) → a different, still-well-formed hash.
    const staleHash = await hashOf(Buffer.concat([vkBuffer, Buffer.alloc(32)]))
    const drifts = await checkVkeyHash({ vkBuffer, expected: staleHash })
    expect(drifts).toHaveLength(1)
    expect(drifts[0].check).toBe("D")
    expect(drifts[0].message).toContain("ZKJWT_VKEY_HASH")
    expect(drifts[0].fix).toContain("recompilePaylinks")
  })

  it("throws on a malformed vk (empty or not a 32-byte multiple), never an inequality", async () => {
    await expect(checkVkeyHash({ vkBuffer: Buffer.alloc(0), expected: TOKEN })).rejects.toThrow(
      DriftError,
    )
    await expect(checkVkeyHash({ vkBuffer: Buffer.alloc(33), expected: TOKEN })).rejects.toThrow(
      DriftError,
    )
  })

  it("throws when the expected constant is malformed (not 64-nibble hex)", async () => {
    await expect(checkVkeyHash({ vkBuffer, expected: "0x1" })).rejects.toThrow(DriftError)
  })
})

describe("checkManifestToken (Check B)", () => {
  const manifest = {
    schemaVersion: "2",
    versions: {
      v4: { current: { token: "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b", l2Token: TOKEN } },
    },
  }

  it("passes when the manifest l2Token matches the registry", () => {
    expect(checkManifestToken({ manifest, stream: "v4", registry })).toEqual([])
  })

  it("compares l2Token, not the L1 token field", () => {
    const moved = structuredClone(manifest)
    moved.versions.v4.current.l2Token = TOKEN_MOVED
    const drifts = checkManifestToken({ manifest: moved, stream: "v4", registry })
    expect(drifts).toHaveLength(1)
    expect(drifts[0].check).toBe("B")
    expect(drifts[0].fix).toContain("pnpm sync")
  })

  it("treats a malformed manifest as a loud error, not an inequality", () => {
    expect(() => checkManifestToken({ manifest: {}, stream: "v4", registry })).toThrow(DriftError)
    expect(() =>
      checkManifestToken({
        manifest: { schemaVersion: "2", versions: {} },
        stream: "v4",
        registry,
      }),
    ).toThrow(DriftError)
  })

  it("treats a short/malformed manifest l2Token as malformed input, not drift", () => {
    const malformed = structuredClone(manifest)
    malformed.versions.v4.current.l2Token = "0x1"
    expect(() => checkManifestToken({ manifest: malformed, stream: "v4", registry })).toThrow(
      DriftError,
    )
  })
})

describe("oxideEntryHash canonical form", () => {
  const entry = {
    version: "v5",
    gitSha: "f".repeat(40),
    timestamp: "2026-08-14T10:53:38.536Z",
    portal: "0x11bC0be27f169651D0e0D8D1aa4fBC6d2E3b6cB5",
    rollupVersion: "1821665230",
  }

  it("ignores timestamp, so a republish is not a change", () => {
    const republished = { ...entry, timestamp: "2026-08-15T00:00:00.000Z" }
    expect(oxideEntryHash(republished)).toBe(oxideEntryHash(entry))
  })

  it("ignores key order, so the identity is the content rather than the serializer", () => {
    const reordered = Object.fromEntries(Object.entries(entry).reverse())
    expect(oxideEntryHash(reordered)).toBe(oxideEntryHash(entry))
  })

  it("moves when any value moves", () => {
    const redeployed = { ...entry, portal: "0x8faD65E95547A52720470Fc5dA66B0C7881b7e7c" }
    expect(oxideEntryHash(redeployed)).not.toBe(oxideEntryHash(entry))
  })

  it("refuses a nested value rather than hashing an order-dependent form", () => {
    expect(() => canonicalizeOxideEntry({ ...entry, nested: { a: 1 } })).toThrow(
      OxideEntryShapeError,
    )
  })

  it("refuses values JSON.stringify cannot represent one-to-one", () => {
    // Each of these is a pair of DISTINCT entries a lossy serialization would collapse — for a
    // drift fingerprint, a collision is missed drift.
    expect(() => canonicalizeOxideEntry({ ...entry, n: 9007199254740993 })).toThrow(
      OxideEntryShapeError,
    )
    expect(() => canonicalizeOxideEntry({ ...entry, n: 1e400 })).toThrow(OxideEntryShapeError)
    expect(() => canonicalizeOxideEntry({ ...entry, n: -0 })).toThrow(OxideEntryShapeError)
    expect(() => canonicalizeOxideEntry({ ...entry, n: undefined })).toThrow(OxideEntryShapeError)
    expect(() => canonicalizeOxideEntry({ ...entry, n: 10n })).toThrow(OxideEntryShapeError)
  })

  it("accepts the JSON-faithful primitives: strings, booleans, null", () => {
    expect(() => canonicalizeOxideEntry({ ...entry, flag: true, absent: null })).not.toThrow()
  })
})

describe("checkOxideEntryHash (Check E)", () => {
  const current = { version: "v5", portal: "0xabc", timestamp: "2026-08-14T10:53:38.536Z" }
  const manifest = { schemaVersion: "3", versions: { v5: { current } } }

  it("passes when the recorded fingerprint matches the live entry", () => {
    expect(
      checkOxideEntryHash({
        manifest,
        stream: "v5",
        expected: oxideEntryHash(current),
        liveId: "0.0.3",
      }),
    ).toEqual([])
  })

  it("reports Check E drift when the live entry has moved off the recorded fingerprint", () => {
    const drifts = checkOxideEntryHash({
      manifest,
      stream: "v5",
      expected: "0x" + "ab".repeat(32),
      liveId: "0.0.3",
    })
    expect(drifts).toHaveLength(1)
    expect(drifts[0].check).toBe("E")
    expect(drifts[0].message).toContain("deployed again")
    expect(drifts[0].message).toContain("0.0.3")
  })

  it("treats the all-zero sentinel as unrecorded — informational, never drift", () => {
    expect(
      checkOxideEntryHash({ manifest, stream: "v5", expected: ENTRY_HASH_SENTINEL, liveId: "0.0.3" }),
    ).toEqual([])
  })

  it("a missing fingerprint is a loud error — the schema requires the field", () => {
    expect(() =>
      checkOxideEntryHash({ manifest, stream: "v5", expected: undefined, liveId: "0.0.3" }),
    ).toThrow(DriftError)
  })

  it("a malformed fingerprint is malformed input, not drift", () => {
    expect(() =>
      checkOxideEntryHash({ manifest, stream: "v5", expected: "0xnothex", liveId: "0.0.3" }),
    ).toThrow(/not a 0x-prefixed/)
  })

  it("a manifest with no current entry for the stream is a loud error", () => {
    expect(() =>
      checkOxideEntryHash({
        manifest: { schemaVersion: "3", versions: {} },
        stream: "v5",
        expected: ENTRY_HASH_SENTINEL,
        liveId: "0.0.3",
      }),
    ).toThrow(DriftError)
  })
})
