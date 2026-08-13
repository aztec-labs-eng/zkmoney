import { describe, expect, it } from "vitest"
import { ConfigProfileError, fetchConfigProfile, resolveVersion } from "../src/client.js"
import { stagingDoc, withVersions } from "./fixture.js"

const PROFILE_URL = "https://config.example/profiles/staging-v5.json"

/** Stub fetch serving one JSON document — the fetchImpl seam exists for exactly this. */
function fetchDoc(doc: unknown): typeof fetch {
  return async () =>
    new Response(JSON.stringify(doc), { status: 200, headers: { "content-type": "application/json" } })
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    throw new Error("expected rejection")
  } catch (e) {
    if (e instanceof ConfigProfileError) return e.code
    throw e
  }
}

describe("fetchConfigProfile", () => {
  it("fetches + validates a profile and resolves versions", async () => {
    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(stagingDoc()) })
    expect(profile.profileId).toBe("staging-v5")
    expect(profile.network).toBe("testnet")

    expect(resolveVersion(profile).versionId).toBe("v2")
    // A pin holds while the document grows underneath it — the point of the override.
    expect(resolveVersion(profile, "v1").versionId).toBe("v1")
    expect(() => resolveVersion(profile, "v3")).toThrow(ConfigProfileError)
    // An override must not reach the prototype chain and hand back `Object` as a version.
    expect(() => resolveVersion(profile, "constructor")).toThrow(ConfigProfileError)
  })

  it("resolves the highest version, ordered numerically rather than as text", async () => {
    const profile = await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: fetchDoc(withVersions("v2", "v10", "v9")),
    })
    // Lexicographic ordering would pick v9 here, and would keep picking it past v100.
    expect(resolveVersion(profile).versionId).toBe("v10")
    expect(resolveVersion(profile, "v2").versionId).toBe("v2")
  })

  it("a malformed document is fatal, not degraded", async () => {
    const doc = stagingDoc()
    delete doc.versions.v2.l1RpcUrl
    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })

  it("an expired profile is fatal", async () => {
    const doc = stagingDoc()
    doc.expiresAt = "2030-01-01T00:00:00Z"
    expect(
      await errorCode(
        fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc), now: () => new Date("2031-01-01T00:00:00Z") }),
      ),
    ).toBe("EXPIRED")
  })
})

/**
 * Documents are fetched by binaries that cannot be updated on demand, so a published field a build
 * predates must not stop it booting. The tolerance covers keys zod reports as `unrecognized_keys` —
 * top-level, `shared`, version and `oxide` additions. A field added inside a contract ENTRY parses
 * through the L1/L2 union and stays fatal: entries extend through `meta`, never new keys.
 * `parseConfigProfile` stays strict — the authoring gates are where new keys get caught.
 */
describe("fetch tolerates keys a build predates", () => {
  it("ignores an unknown key at any depth, keeping the rest of the document", async () => {
    const doc = stagingDoc()
    doc.somethingLater = { added: true }
    doc.shared.laterShared = "x"
    doc.versions.v2.laterVersion = 1
    doc.versions.v2.oxide.laterPointer = "z"
    // Contract entries are closed shapes: their extension point is `meta`, which passes verbatim.
    doc.versions.v2.contracts.claimFpc.meta.laterField = "y"

    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    expect(profile.profileId).toBe("staging-v5")
    expect(profile.versions.v2?.nodeUrl).toBe("https://node.example")
    expect(profile.versions.v2?.contracts.sponsorFPC?.address).toBeDefined()
    expect(profile.versions.v2?.oxide.manifestUrl).toBe("https://manifest.example/staging.json")
    const claimFpc = profile.versions.v2!.contracts.claimFpc!
    expect("meta" in claimFpc && claimFpc.meta?.laterField).toBe("y")
    expect("somethingLater" in profile).toBe(false)
  })

  it("still rejects a real violation that arrives alongside an unknown key", async () => {
    const doc = stagingDoc()
    doc.somethingLater = true
    doc.shared.l1ChainId = 1

    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })

  it("a retired field is an unknown key, not a violation — an old document still boots", async () => {
    // `canonical` shipped in no published document, but the shape it represents — a field this
    // build no longer knows — is exactly what an already-published profile may grow.
    const doc = stagingDoc()
    doc.canonical = "v2"

    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    expect("canonical" in profile).toBe(false)
  })

  it("a field added inside a contract entry stays fatal — entries extend through meta", async () => {
    const doc = stagingDoc()
    doc.versions.v2.contracts.sponsorFPC.futureField = true

    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })
})

describe("fetchConfigProfile timeout", () => {
  it("gives up on a connection that is accepted and never answered", async () => {
    // The failure the caller must never see is no failure at all: every boot gate renders a
    // loading state until this settles, and only surfaces retry once it rejects.
    const hangs: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })

    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: hangs, timeoutMs: 5 }))).toBe(
      "HTTP_ERROR",
    )
  })

  it("names the timeout so the retry screen says why", async () => {
    const hangs: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })

    await expect(
      fetchConfigProfile(PROFILE_URL, { fetchImpl: hangs, timeoutMs: 5 }),
    ).rejects.toThrow(/no response within 5ms/)
  })
})
