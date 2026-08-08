import { afterEach, describe, expect, it } from "vitest"
import { createConfigServiceApp } from "../src/serve.ts"
import { ConfigProfileError, fetchConfigProfile, resolveBand } from "../src/client.ts"
import { testnetDoc, writeProfilesDir, listen, type RunningApp } from "./helpers.ts"

let running: RunningApp | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

async function serveDocs(docs: any[], names?: string[]): Promise<string> {
  running = await listen(createConfigServiceApp({ profilesDir: writeProfilesDir(docs, names) }))
  return running.baseUrl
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
  it("fetches + validates a profile end to end against the real server", async () => {
    const base = await serveDocs([testnetDoc()])
    const profile = await fetchConfigProfile(`${base}/profiles/testnet.json`)
    expect(profile.profileId).toBe("testnet")
    expect(profile.class).toBe("staging")
  })

  it("refuses a staging profile in a production-only build (fail closed)", async () => {
    const base = await serveDocs([testnetDoc()])
    expect(
      await errorCode(fetchConfigProfile(`${base}/profiles/testnet.json`, { allowedClasses: ["production"] })),
    ).toBe("CLASS_REFUSED")
  })

  it("treats an unknown class as ephemeral and refuses it in a release allow-list", async () => {
    const doc = testnetDoc()
    doc.class = "preview"
    doc.expiresAt = "2030-01-01T00:00:00Z"
    // Serve raw via a name matching profileId; server-side strict validation would reject the
    // unknown class, so serve from a plain static route instead.
    const app = (await import("express")).default()
    app.get("/p.json", (_req, res) => res.json(doc))
    running = await listen(app)

    const lax = await fetchConfigProfile(`${running.baseUrl}/p.json`)
    expect(lax.class).toBe("ephemeral")
    expect(
      await errorCode(
        fetchConfigProfile(`${running.baseUrl}/p.json`, { allowedClasses: ["production", "staging"] }),
      ),
    ).toBe("CLASS_REFUSED")
  })

  it("a 404 is fatal — a torn-down profile never degrades to silence", async () => {
    const base = await serveDocs([testnetDoc()])
    expect(await errorCode(fetchConfigProfile(`${base}/profiles/gone.json`))).toBe("NOT_FOUND")
  })

  it("an expired profile is fatal", async () => {
    const doc = testnetDoc()
    doc.class = "ephemeral"
    doc.expiresAt = "2030-01-01T00:00:00Z"
    const base = await serveDocs([doc])
    expect(
      await errorCode(
        fetchConfigProfile(`${base}/profiles/testnet.json`, { now: () => new Date("2031-01-01T00:00:00Z") }),
      ),
    ).toBe("EXPIRED")
  })

  it("rejects malformed documents with the violations listed", async () => {
    const app = (await import("express")).default()
    app.get("/p.json", (_req, res) => res.json({ schemaVersion: "1" }))
    running = await listen(app)
    expect(await errorCode(fetchConfigProfile(`${running.baseUrl}/p.json`))).toBe("INVALID_PROFILE")
  })
})

describe("resolveBand", () => {
  it("defaults to the canonical pointer and honors explicit overrides", async () => {
    const base = await serveDocs([testnetDoc()])
    const profile = await fetchConfigProfile(`${base}/profiles/testnet.json`)

    expect(resolveBand(profile).bandId).toBe("v5")
    expect(resolveBand(profile, "v4").band.l1.exitSubsidyManager).toBeDefined()
    expect(() => resolveBand(profile, "v9")).toThrow(ConfigProfileError)
  })
})
