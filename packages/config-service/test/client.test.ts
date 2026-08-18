import { describe, expect, it, vi } from "vitest"
import {
  ConfigProfileError,
  checkOxideEntryPin,
  fetchConfigProfile,
  resolveVersion,
} from "../src/client.js"
import { parseConfigProfile } from "../src/schema.js"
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

    expect(resolveVersion(profile).versionId).toBe("0.0.2")
    // A pin holds while the document grows underneath it — the point of the override.
    expect(resolveVersion(profile, "0.0.1").versionId).toBe("0.0.1")
    expect(() => resolveVersion(profile, "0.0.9")).toThrow(ConfigProfileError)
    // An override must not reach the prototype chain and hand back `Object` as a version.
    expect(() => resolveVersion(profile, "constructor")).toThrow(ConfigProfileError)
  })

  it("resolves the version `current` names, not the greatest id", async () => {
    const doc = withVersions("0.0.2", "0.1.0", "0.0.9")
    doc.current = "0.0.2"
    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    // An ordering rule would serve 0.1.0 here. A rollback onto 0.0.2, or a 0.1.0 published ahead of
    // its cutover, both look exactly like this — and neither is expressible by picking a maximum.
    expect(resolveVersion(profile).versionId).toBe("0.0.2")
    // The versions it did not name stay reachable, but only on purpose.
    expect(resolveVersion(profile, "0.1.0").versionId).toBe("0.1.0")
  })

  it("guards the default path against a hand-built object with a dangling current", () => {
    // Parse-time validation makes this unreachable for a fetched document; the resolver's own
    // guard covers callers that assemble the object themselves.
    const doc = withVersions("0.0.2")
    doc.current = "9.9.9"
    expect(() => resolveVersion(doc)).toThrow(ConfigProfileError)
  })

  it("a malformed document is fatal, not degraded", async () => {
    const doc = stagingDoc()
    delete doc.versions["0.0.2"].l1RpcUrl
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
    doc.versions["0.0.2"].laterVersion = 1
    doc.versions["0.0.2"].oxide.laterPointer = "z"
    // Contract entries are closed shapes: their extension point is `meta`, which passes verbatim.
    doc.versions["0.0.2"].contracts.claimFpc.meta.laterField = "y"

    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    expect(profile.profileId).toBe("staging-v5")
    expect(profile.versions["0.0.2"]?.nodeUrl).toBe("https://node.example")
    expect(profile.versions["0.0.2"]?.contracts.sponsorFPC?.address).toBeDefined()
    expect(profile.versions["0.0.2"]?.oxide.manifestUrl).toBe("https://manifest.example/staging.json")
    const claimFpc = profile.versions["0.0.2"]!.contracts.claimFpc!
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

  it("prunes a field this build does not know from an otherwise current-shape document", async () => {
    // `canonical` shipped in no published document, but the shape it represents — a field this
    // build no longer knows — is exactly what an already-published profile may grow.
    const doc = stagingDoc()
    doc.canonical = "0.0.2"

    const profile = await fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) })
    expect("canonical" in profile).toBe(false)
  })

  it("a document missing required fields is fatal — pruning tolerates additions, not omissions", async () => {
    // A document predating `current`/`deployedAt` fails as INVALID_PROFILE rather than resolving
    // with an invented default, and unknown keys alongside must not mask the omission.
    const doc = stagingDoc()
    delete doc.current
    for (const version of Object.values<any>(doc.versions)) delete version.deployedAt
    doc.somethingLater = true

    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })

  it("an addressed per-instance row stays fatal through the wire-tolerant path", async () => {
    const doc = stagingDoc()
    doc.versions["0.0.2"].contracts.paylinkDirect = {
      address: "0x" + "1".repeat(64),
      classId: "0x" + "2".repeat(64),
    }
    // An unknown key alongside the violation forces the prune-and-reparse to actually run —
    // the violation must survive the second parse, not just the first.
    doc.futureField = true
    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })

  it("a field added inside a contract entry stays fatal — entries extend through meta", async () => {
    const doc = stagingDoc()
    doc.versions["0.0.2"].contracts.sponsorFPC.futureField = true

    expect(await errorCode(fetchConfigProfile(PROFILE_URL, { fetchImpl: fetchDoc(doc) }))).toBe(
      "INVALID_PROFILE",
    )
  })
})

describe("checkOxideEntryPin — every consumer's free advisory", () => {
  const PINNED = "2026-08-10T09:00:00.000Z" // the live version's pin in the shared fixture
  const MANIFEST_URL = "https://manifest.example/staging.json"

  function manifestWith(timestamp: unknown) {
    return { schemaVersion: "3", versions: { v5: { current: { portal: "0xabc", timestamp } } } }
  }

  function routed(manifest: unknown): typeof fetch {
    return (async (url: RequestInfo | URL) =>
      String(url) === MANIFEST_URL
        ? new Response(JSON.stringify(manifest), { status: 200 })
        : new Response("not found", { status: 404 })) as unknown as typeof fetch
  }

  it("warns when the live entry was published after the pin", async () => {
    const warn = vi.fn()
    await checkOxideEntryPin(
      parseConfigProfile(stagingDoc()),
      routed(manifestWith("2026-08-14T10:53:38.536Z")),
      warn,
    )
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]?.[0]).toContain("published 2026-08-14T10:53:38.536Z")
    expect(warn.mock.calls[0]?.[0]).toContain(PINNED)
  })

  it("stays silent on the same instant, even respelled", async () => {
    const warn = vi.fn()
    await checkOxideEntryPin(
      parseConfigProfile(stagingDoc()),
      routed(manifestWith("2026-08-10T09:00:00.000+00:00")),
      warn,
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it("stays silent on the sentinel — CI reports unrecorded pins, boots do not", async () => {
    const doc = stagingDoc()
    doc.versions["0.0.2"].oxide.expectedEntryTimestamp = "1970-01-01T00:00:00Z"
    const fetchImpl = vi.fn(routed(manifestWith("2026-08-14T10:53:38.536Z")))
    const warn = vi.fn()
    await checkOxideEntryPin(parseConfigProfile(doc), fetchImpl as never, warn)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it("never warns and never rejects on an unreachable or malformed manifest", async () => {
    const warn = vi.fn()
    const down = (async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch
    await checkOxideEntryPin(parseConfigProfile(stagingDoc()), down, warn)
    await checkOxideEntryPin(parseConfigProfile(stagingDoc()), routed({ nonsense: true }), warn)
    await checkOxideEntryPin(parseConfigProfile(stagingDoc()), routed(manifestWith(undefined)), warn)
    expect(warn).not.toHaveBeenCalled()
  })

  function recordingFetch(calls: string[]): typeof fetch {
    return (async (url: RequestInfo | URL) => {
      calls.push(String(url))
      return String(url) === MANIFEST_URL
        ? new Response(JSON.stringify(manifestWith(PINNED)), { status: 200 })
        : new Response(JSON.stringify(stagingDoc()), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
    }) as unknown as typeof fetch
  }

  it("runs from fetchConfigProfile, unawaited, when the expected identity matches", async () => {
    const calls: string[] = []
    await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: recordingFetch(calls),
      expectedProfileId: "staging-v5",
      expectedNetwork: "testnet",
    })
    await vi.waitFor(() => expect(calls).toContain(MANIFEST_URL))
  })

  it("runs when a caller with no identity expectation vouches for the URL", async () => {
    const calls: string[] = []
    await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: recordingFetch(calls),
      oxideEntryPinCheck: true,
    })
    await vi.waitFor(() => expect(calls).toContain(MANIFEST_URL))
  })

  it("never fetches the document-named URL without an expectation or an explicit vouch", async () => {
    const calls: string[] = []
    await fetchConfigProfile(PROFILE_URL, { fetchImpl: recordingFetch(calls) })
    expect(calls).toEqual([PROFILE_URL])
  })

  it("never fetches the document-named URL for a document the caller is about to reject", async () => {
    // The advisory is I/O to a URL the DOCUMENT chose; a wrong document must not get it. The
    // identity FAILURE stays the caller's to raise — the gate only withholds the probe.
    const calls: string[] = []
    const profile = await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: recordingFetch(calls),
      expectedProfileId: "some-other-tier",
    })
    expect(profile.profileId).toBe("staging-v5")
    expect(calls).toEqual([PROFILE_URL])
  })

  it("can be disabled outright", async () => {
    const calls: string[] = []
    await fetchConfigProfile(PROFILE_URL, {
      fetchImpl: recordingFetch(calls),
      expectedProfileId: "staging-v5",
      oxideEntryPinCheck: false,
    })
    expect(calls).toEqual([PROFILE_URL])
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
