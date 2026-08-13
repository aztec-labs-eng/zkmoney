import { readFileSync } from "fs"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { CONTRACT_SERVICE_VERSION } from "../../core/src/constants/index.js"
import {
  DriftError,
  assertHexAddress,
  checkManifestToken,
  checkVkeyHash,
  resolveStagingOxidePointer,
  sameAddress,
} from "../scripts/check-paylink-freshness.js"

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
    versions: {
      v1: { oxide: { manifestUrl: "https://manifests.test/old.json", stack: "v4" } },
      v2: { oxide: { manifestUrl: "https://manifests.test/staging.json", stack: "v5" } },
    },
  }

  it("resolves manifestUrl + stack from the live (highest) version", () => {
    expect(resolveStagingOxidePointer(doc)).toEqual({
      manifestUrl: "https://manifests.test/staging.json",
      stack: "v5",
    })
  })

  it("orders version ids numerically, so v10 outranks v9", () => {
    expect(
      resolveStagingOxidePointer({
        versions: {
          v9: { oxide: { manifestUrl: "https://manifests.test/nine.json", stack: "v4" } },
          v10: { oxide: { manifestUrl: "https://manifests.test/ten.json", stack: "v5" } },
        },
      }).manifestUrl,
    ).toBe("https://manifests.test/ten.json")
  })

  it("rejects version ids the schema would reject, rather than ranking them", () => {
    for (const bad of ["v0", "v01", "v10000", "garbage", "V1", "v"]) {
      expect(() =>
        resolveStagingOxidePointer({
          versions: { [bad]: { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } } },
        }),
      ).toThrow(DriftError)
    }
    // One malformed key alongside valid ones is still malformed — it may be the live one.
    expect(() =>
      resolveStagingOxidePointer({
        versions: {
          v1: { oxide: { manifestUrl: "https://x.test/m.json", stack: "v5" } },
          v01: { oxide: { manifestUrl: "https://x.test/other.json", stack: "v5" } },
        },
      }),
    ).toThrow(DriftError)
    expect(() => resolveStagingOxidePointer({ versions: [] })).toThrow(DriftError)
  })

  it("raises DriftError on a malformed profile, never an incidental TypeError", () => {
    expect(() => resolveStagingOxidePointer({})).toThrow(DriftError)
    expect(() => resolveStagingOxidePointer({ versions: {} })).toThrow(DriftError)
    expect(() =>
      resolveStagingOxidePointer({
        versions: { v1: { oxide: { manifestUrl: "", stack: "v5" } } },
      }),
    ).toThrow(DriftError)
    expect(() =>
      resolveStagingOxidePointer({
        versions: { v1: { oxide: { manifestUrl: "https://manifests.test/x.json", stack: "" } } },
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
