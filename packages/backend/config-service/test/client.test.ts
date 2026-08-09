import { describe, expect, it } from "vitest"
import { ConfigProfileError, fetchConfigProfile, resolveBand } from "../src/client.ts"
import { testnetDoc } from "./helpers.ts"

const PROFILE_URL = "https://config.example/profiles/testnet.json"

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
  it("fetches + validates a profile and resolves bands", async () => {
    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(testnetDoc()) })
    expect(profile.profileId).toBe("testnet")
    expect(profile.class).toBe("staging")

    expect(resolveBand(profile).bandId).toBe(profile.canonical)
    const other = Object.keys(profile.bands).find((b) => b !== profile.canonical)!
    expect(resolveBand(profile, other).bandId).toBe(other)
    expect(() => resolveBand(profile, "no-such-band")).toThrow(ConfigProfileError)
  })

  it("refuses a staging profile in a production-only build (fail closed)", async () => {
    expect(
      await errorCode(
        fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(testnetDoc()), allowedClasses: ["production"] }),
      ),
    ).toBe("CLASS_REFUSED")
  })

  it("treats an unknown class as ephemeral and refuses it in a release allow-list", async () => {
    const doc = testnetDoc()
    doc.class = "preview"
    doc.expiresAt = "2030-01-01T00:00:00Z"

    const lax = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    expect(lax.class).toBe("ephemeral")
    expect(
      await errorCode(
        fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc), allowedClasses: ["production", "staging"] }),
      ),
    ).toBe("CLASS_REFUSED")
  })

  it("an expired profile is fatal", async () => {
    const doc = testnetDoc()
    doc.class = "ephemeral"
    doc.expiresAt = "2030-01-01T00:00:00Z"
    expect(
      await errorCode(
        fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc), now: () => new Date("2031-01-01T00:00:00Z") }),
      ),
    ).toBe("EXPIRED")
  })
})
