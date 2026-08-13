import { describe, expect, it } from "vitest"
import { ConfigProfileError, fetchConfigProfile, resolveVersion } from "../src/client.ts"
import { stagingDoc, withVersions } from "./helpers.ts"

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

    expect(resolveVersion(profile).versionId).toBe("v1")
    expect(resolveVersion(profile, "v1").versionId).toBe("v1")
    expect(() => resolveVersion(profile, "v2")).toThrow(ConfigProfileError)
    // An override must not reach the prototype chain and hand back `Object` as a version.
    expect(() => resolveVersion(profile, "constructor")).toThrow(ConfigProfileError)
  })

  it("resolves the highest version, ordered numerically rather than as text", async () => {
    const profile = await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: fetchDoc(withVersions("v2", "v10", "v9")),
    })
    // Lexicographic ordering would pick v9 here, and would keep picking it past v100.
    expect(resolveVersion(profile).versionId).toBe("v10")
    // A pin holds while the document grows underneath it — the point of the override.
    expect(resolveVersion(profile, "v2").versionId).toBe("v2")
  })

  it("a malformed document is fatal, not degraded", async () => {
    const doc = stagingDoc()
    delete doc.versions.v1.l1RpcUrl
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
