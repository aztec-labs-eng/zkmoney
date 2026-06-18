import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { CONTRACT_SERVICE_VERSION } from "../../core/src/constants/index.js"
import {
  DriftError,
  PAYLINK_ARTIFACTS,
  TOKEN_ADDRESS_PATTERN,
  assertHexAddress,
  checkArtifactClassIds,
  checkManifestToken,
  checkSourceAddresses,
  checkVkeyHash,
  extractAddress,
  noArtifactsBuilt,
  sameAddress,
} from "../scripts/check-paylink-freshness.js"

const TOKEN = "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"
// Full-width (64-nibble) variant — assertHexAddress enforces full-width
// addresses, so the "moved" fixture must stay well-formed to exercise the
// drift path rather than the malformed-input path.
const TOKEN_MOVED = TOKEN.slice(0, -1) + "8"

// Mirrors the committed shape of libs/paylink_note/src/lib.nr — the patcher
// in deploy.ts writes the address on its own line with a trailing comma.
// TOKEN_ADDRESS is the only address still baked into a paylink artifact; the
// OIDC key registry and zkJWT vkey hash are now per-deposit note bindings.
const tokenSource = [
  "pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(",
  `    ${TOKEN},`,
  ");",
].join("\n")

// Keyed by the live constant so a CONTRACT_SERVICE_VERSION bump keeps the
// fixtures valid automatically (the lookup contract itself is pinned by the
// version-key-miss test below).
const registry = {
  [CONTRACT_SERVICE_VERSION]: {
    assertedToken: { address: { testnet: TOKEN, mainnet: "", sandbox: "" } },
  },
}

describe("extractAddress", () => {
  it("pulls the hex literal out of the real multiline from_field shape", () => {
    expect(extractAddress(tokenSource, TOKEN_ADDRESS_PATTERN, "TOKEN_ADDRESS")).toBe(TOKEN)
  })

  it("fails loudly when the declaration is missing (no false pass)", () => {
    expect(() => extractAddress("// nothing here", TOKEN_ADDRESS_PATTERN, "TOKEN_ADDRESS")).toThrow(
      DriftError,
    )
  })

  it("rejects multiple declarations — a commented-out old copy must not be silently picked", () => {
    const withCommentedDuplicate = [
      "// pub global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(0x01,);",
      tokenSource,
    ].join("\n")
    expect(() =>
      extractAddress(withCommentedDuplicate, TOKEN_ADDRESS_PATTERN, "TOKEN_ADDRESS"),
    ).toThrow(/expected exactly one/)
  })
})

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

describe("checkSourceAddresses (Check A)", () => {
  it("passes when source and registry agree", () => {
    expect(checkSourceAddresses({ tokenSource, registry })).toEqual([])
  })

  it("reports drift when the registry token moved but the source did not", () => {
    const movedRegistry = structuredClone(registry)
    movedRegistry[CONTRACT_SERVICE_VERSION].assertedToken.address.testnet = TOKEN_MOVED
    const drifts = checkSourceAddresses({ tokenSource, registry: movedRegistry })
    expect(drifts).toHaveLength(1)
    expect(drifts[0].check).toBe("A")
    expect(drifts[0].message).toContain("TOKEN_ADDRESS")
  })

  it("fails loudly when the registry slot is empty", () => {
    const emptyRegistry = structuredClone(registry)
    emptyRegistry[CONTRACT_SERVICE_VERSION].assertedToken.address.testnet = ""
    expect(() => checkSourceAddresses({ tokenSource, registry: emptyRegistry })).toThrow(DriftError)
  })

  it("fails loudly when the registry lacks the CONTRACT_SERVICE_VERSION key entirely", () => {
    const wrongVersion = { "9.9.9": registry[CONTRACT_SERVICE_VERSION] }
    expect(() => checkSourceAddresses({ tokenSource, registry: wrongVersion })).toThrow(DriftError)
  })
})

describe("checkArtifactClassIds (Check C)", () => {
  // Real artifact loading is exercised by the integration run in CI (the
  // script executes against the committed tree). These tests cover the
  // drift/absence paths with the artifact loader short-circuited by absence.
  it("reports a missing artifact as drift, not a skip", async () => {
    const drifts = await checkArtifactClassIds({
      artifactJsonByKey: { paylinkEmail: undefined },
      expected: { paylinkEmail: "0x01" },
    })
    expect(drifts.some((d) => d.message.includes("paylink_email") && d.check === "C")).toBe(true)
  })

  it("reports every absent artifact — all four flavors enumerated, none silently skipped", async () => {
    const artifactJsonByKey: Record<string, unknown> = {}
    for (const { key } of PAYLINK_ARTIFACTS) {
      artifactJsonByKey[key] = undefined
    }
    const drifts = await checkArtifactClassIds({ artifactJsonByKey, expected: {} })
    expect(drifts).toHaveLength(PAYLINK_ARTIFACTS.length)
  })

  it("reports a missing constants key as drift when the artifact IS present (zkp_name regression guard)", async () => {
    // Truthy artifact stub: the constants-key check fires before any artifact
    // loading, so the stub never reaches loadContractArtifact.
    const artifactJsonByKey: Record<string, unknown> = { paylinkEmail: {} }
    const drifts = await checkArtifactClassIds({ artifactJsonByKey, expected: {} })
    expect(
      drifts.some((d) => d.message.includes("no entry for paylinkEmail") && d.check === "C"),
    ).toBe(true)
  })

  it("noArtifactsBuilt distinguishes clean checkout (skip C) from partial builds (drift)", () => {
    const none: Record<string, unknown> = {}
    for (const { key } of PAYLINK_ARTIFACTS) {
      none[key] = undefined
    }
    expect(noArtifactsBuilt(none)).toBe(true)
    // One artifact present → NOT a clean checkout; the missing three must
    // surface as drift via checkArtifactClassIds, never as a skip.
    expect(noArtifactsBuilt({ ...none, paylinkEmail: {} })).toBe(false)
  })

  it("covers all four paylink flavors by enumeration", () => {
    expect(PAYLINK_ARTIFACTS.map((p) => p.key).sort()).toEqual([
      "paylinkDirect",
      "paylinkEmail",
      "paylinkTwitter",
      "paylinkZKPName",
    ])
    // The casing that broke refreshPaylinkClassIdSnapshot — keep it pinned.
    expect(PAYLINK_ARTIFACTS.find((p) => p.dir === "paylink_zkp_name")?.pascal).toBe(
      "PaylinkZKPName",
    )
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
    expect(drifts[0].fix).toContain("recompilePaylinks")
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
