/**
 * OxideEnvRegistryClient — unit tests.
 *
 * The client is pure HTTP + in-memory state + an optional storage cache tier,
 * so everything here runs offline with an injected fetchFunction. The fixture
 * (`fixtures/manifest.json`) is the CANONICAL manifest fixture — the
 * address-registry sync-script tests read the same file by repo-relative path
 * to assert validator parity, so schema changes here are felt in both suites.
 *
 * Covered invariants (plan U2):
 *   - atomic frozen tuple with stable identity across identical re-fetches
 *   - monotonic apply (R13): older-timestamp tuples are discarded
 *   - manifest-incompatible vs fetch-failed classification, fail-closed
 *   - initialize() lifecycle: cache hydration before live fetch; boot retry
 *     only when no tuple exists from any tier
 *   - single-flight refresh; dispose() cancels timers and silences in-flight
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, resolve } from "path"
import {
  OxideEnvRegistryClient,
  OxideManifestValidationError,
  extractOxideEnvTuple,
} from "../../src/services/OxideEnvRegistryClient.js"
import type {
  CachedOxideTuple,
  FetchFunction,
  IContractServiceStorage,
  OxideEnvProfile,
  OxideEnvTuple,
} from "@obsidion/core/types"

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURE_PATH = resolve(__dirname, "fixtures/manifest.json")
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"))

const PROFILE: OxideEnvProfile = {
  manifestUrl: "https://manifest.invalid/dev.json",
  version: "v4",
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

const fetchReturning = (body: unknown, status = 200): FetchFunction => {
  return async () => jsonResponse(body, status)
}

const fetchThrowing = (): FetchFunction => {
  return async () => {
    throw new Error("network down")
  }
}

/** Minimal storage stub exposing only the optional tuple-cache methods. */
function makeCacheStorage(initial: CachedOxideTuple | null = null) {
  let cache = initial
  const storage = {
    getOxideTupleCache: vi.fn(async () => cache),
    setOxideTupleCache: vi.fn(async (next: CachedOxideTuple) => {
      cache = next
    }),
  } as unknown as IContractServiceStorage
  return { storage, getCache: () => cache }
}

function clone(value: unknown): any {
  return JSON.parse(JSON.stringify(value))
}

describe("extractOxideEnvTuple", () => {
  it("extracts the pinned version's tuple, sourcing the shared block over current", () => {
    const { tuple, timestampMs } = extractOxideEnvTuple(fixture, "v4")
    // The enclaveUrl ↔ portal ↔ pcr0 attestation triple + l2Token come from current:
    expect(tuple.portal).toBe("0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1")
    expect(tuple.l2Token).toBe(
      "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517",
    )
    expect(tuple.enclaveUrl).toBe("http://54.235.34.228:8080/rpc")
    // token / certManager / nitroValidator come from the top-level shared block:
    expect(tuple.token).toBe("0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b")
    expect(tuple.certManager).toBe("0xdc25e0563bf6461ff8de03e8a6d99ec48e10a1ca")
    expect(tuple.nitroValidator).toBe("0xdff96f42bd7be2c7eb6b2653008f4bc14f8982d1")
    expect(timestampMs).toBe(Date.parse("2026-05-25T01:07:44.436Z"))
    expect(Object.isFrozen(tuple)).toBe(true)
  })

  it("rejects an unsupported schemaVersion", () => {
    const bad = { ...clone(fixture), schemaVersion: "3" }
    expect(() => extractOxideEnvTuple(bad, "v4")).toThrow(OxideManifestValidationError)
  })

  it("rejects a missing pinned version key", () => {
    expect(() => extractOxideEnvTuple(fixture, "v99")).toThrow(OxideManifestValidationError)
  })

  it("rejects malformed addresses and URLs", () => {
    const shortPortal = clone(fixture)
    shortPortal.versions.v4.current.portal = "0xd0f9d0c24acd6374a654c61cb2662e6250cdb4" // 19 bytes
    expect(() => extractOxideEnvTuple(shortPortal, "v4")).toThrow(OxideManifestValidationError)

    const badL2 = clone(fixture)
    badL2.versions.v4.current.l2Token = "not-hex"
    expect(() => extractOxideEnvTuple(badL2, "v4")).toThrow(OxideManifestValidationError)

    const ftpEnclave = clone(fixture)
    ftpEnclave.versions.v4.current.enclaveUrl = "ftp://10.0.0.1/rpc"
    expect(() => extractOxideEnvTuple(ftpEnclave, "v4")).toThrow(OxideManifestValidationError)
  })

  it("rejects a missing or unparseable timestamp (R13 prerequisite)", () => {
    const missing = clone(fixture)
    delete missing.versions.v4.current.timestamp
    expect(() => extractOxideEnvTuple(missing, "v4")).toThrow(OxideManifestValidationError)

    const garbage = clone(fixture)
    garbage.versions.v4.current.timestamp = "2026-99-99Tnot-a-time"
    expect(() => extractOxideEnvTuple(garbage, "v4")).toThrow(OxideManifestValidationError)
  })

  it("staging back-compat: a flat manifest with no shared block reads token/cert from current", () => {
    const staging = clone(fixture)
    delete staging.shared
    staging.versions.v4.current.token = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
    staging.versions.v4.current.certManager = "0xdc25e0563bf6461ff8de03e8a6d99ec48e10a1ca"
    staging.versions.v4.current.nitroValidator = "0xdff96f42bd7be2c7eb6b2653008f4bc14f8982d1"
    const { tuple } = extractOxideEnvTuple(staging, "v4")
    expect(tuple.token).toBe("0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b")
    expect(tuple.certManager).toBe("0xdc25e0563bf6461ff8de03e8a6d99ec48e10a1ca")
    expect(tuple.nitroValidator).toBe("0xdff96f42bd7be2c7eb6b2653008f4bc14f8982d1")
  })

  it("rejects token absent from BOTH shared and current (token stays required, D5)", () => {
    const noToken = clone(fixture)
    delete noToken.shared.token // current is already token-less in the dev-shaped fixture
    expect(() => extractOxideEnvTuple(noToken, "v4")).toThrow(OxideManifestValidationError)
  })

  it("rejects a malformed shared.token (required-pattern enforced on the shared value)", () => {
    const badShared = clone(fixture)
    badShared.shared.token = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6" // 19 bytes
    expect(() => extractOxideEnvTuple(badShared, "v4")).toThrow(OxideManifestValidationError)
  })

  it("per-field fallback: certManager only in current resolves from current", () => {
    const partial = clone(fixture)
    delete partial.shared.certManager
    partial.versions.v4.current.certManager = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const { tuple } = extractOxideEnvTuple(partial, "v4")
    expect(tuple.token).toBe("0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b") // still from shared
    expect(tuple.certManager).toBe("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") // fell back to current
  })

  it("the atomicity triple is current-only: a stray shared.portal is ignored", () => {
    const strayPortal = clone(fixture)
    strayPortal.shared.portal = "0x9999999999999999999999999999999999999999"
    const { tuple } = extractOxideEnvTuple(strayPortal, "v4")
    expect(tuple.portal).toBe("0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1") // from current, not shared
  })
})

describe("OxideEnvRegistryClient", () => {
  let clients: OxideEnvRegistryClient[]

  beforeEach(() => {
    clients = []
  })
  afterEach(() => {
    for (const c of clients) c.dispose()
    vi.useRealTimers()
  })

  function makeClient(deps: Partial<ConstructorParameters<typeof OxideEnvRegistryClient>[0]>) {
    const client = new OxideEnvRegistryClient({ profile: PROFILE, ...deps })
    clients.push(client)
    return client
  }

  it("applies a valid manifest: frozen tuple, cache updated, one notification", async () => {
    const { storage, getCache } = makeCacheStorage()
    const client = makeClient({ fetchFunction: fetchReturning(fixture), storage })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.initialize()

    const tuple = client.getCurrentTuple()
    expect(tuple).not.toBeNull()
    expect(Object.isFrozen(tuple)).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBe(tuple)
    expect(client.getResolutionState()).toMatchObject({ source: "live", failureMode: null })
    expect(getCache()?.tuple.enclaveUrl).toBe("http://54.235.34.228:8080/rpc")
    expect(getCache()?.manifestVersion).toBe("v4")
  })

  it("identical re-fetch: no notification, stable tuple reference", async () => {
    const client = makeClient({ fetchFunction: fetchReturning(fixture) })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.refresh()
    const first = client.getCurrentTuple()
    await client.refresh()

    expect(client.getCurrentTuple()).toBe(first)
    expect(seen).toHaveLength(1)
  })

  it("concurrent refresh() calls share one fetch (single-flight)", async () => {
    let calls = 0
    const counting: FetchFunction = async () => {
      calls += 1
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: counting })
    await Promise.all([client.refresh(), client.refresh(), client.refresh()])
    expect(calls).toBe(1)
  })

  it("discards an older-timestamp tuple with a different portal (R13)", async () => {
    const newer = clone(fixture)
    const older = clone(fixture)
    older.versions.v4.current.timestamp = "2026-05-24T00:00:00.000Z"
    older.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"

    const bodies = [newer, older]
    const sequenced: FetchFunction = async () => jsonResponse(bodies.shift())
    const client = makeClient({ fetchFunction: sequenced })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.refresh()
    const applied = client.getCurrentTuple()
    await client.refresh()

    expect(client.getCurrentTuple()).toBe(applied)
    expect(client.getCurrentTuple()?.portal).toBe("0xd0f9d0c24acd6374a654c61cb2662e6250cdb4f1")
    expect(seen).toHaveLength(1)
  })

  it("applies a newer tuple and notifies with the complete new snapshot", async () => {
    const rolled = clone(fixture)
    rolled.versions.v4.current.timestamp = "2026-06-01T00:00:00.000Z"
    rolled.versions.v4.current.enclaveUrl = "http://10.1.2.3:8080/rpc"
    rolled.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"

    const bodies = [clone(fixture), rolled]
    const sequenced: FetchFunction = async () => jsonResponse(bodies.shift())
    const client = makeClient({ fetchFunction: sequenced })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.refresh()
    await client.refresh()

    expect(seen).toHaveLength(2)
    // Atomicity: the notified snapshot carries portal AND enclaveUrl together.
    expect(seen[1].enclaveUrl).toBe("http://10.1.2.3:8080/rpc")
    expect(seen[1].portal).toBe("0x37b19a128ee7cd86c674a38aa0976d81a765e4c4")
    expect(client.getCurrentTuple()).toBe(seen[1])
  })

  describe("deployment-identity gitSha drift WARN", () => {
    const FIXTURE_GIT_SHA = "6f6eb28bc612bf116c58d29a07145a6648dd1ba1"
    const DRIFT_SUBSTRING = "rolled away from the vendored pin"
    let warnSpy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    })
    afterEach(() => {
      warnSpy.mockRestore()
    })

    const driftWarnings = () =>
      warnSpy.mock.calls.filter((args) => String(args[0]).includes(DRIFT_SUBSTRING))

    it("warns AND still applies the tuple when a non-empty live gitSha differs from expectedGitSha", async () => {
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "0".repeat(40) }
      const client = makeClient({ profile, fetchFunction: fetchReturning(fixture) })
      const seen: OxideEnvTuple[] = []
      client.subscribe((t) => seen.push(t))

      await client.refresh()

      // Non-blocking: the drifted tuple still applied and notified.
      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(seen).toHaveLength(1)
      // And the drift was surfaced.
      expect(driftWarnings()).toHaveLength(1)
    })

    it("warns at boot when a cache-hydrated tuple is already a rolled cut (live re-fetch unchanged)", async () => {
      // boot-against-an-already-rolled-cut: the cache holds the rolled tuple and
      // the live re-fetch returns the SAME tuple (changed === false), so the WARN
      // must come from the cache-hydration path — not be skipped with the live log.
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "0".repeat(40) }
      const cachedTuple = extractOxideEnvTuple(fixture, "v4").tuple
      const { storage } = makeCacheStorage({
        tuple: cachedTuple,
        manifestVersion: "v4",
        fetchedAt: 1000,
      })
      const client = makeClient({ profile, fetchFunction: fetchReturning(fixture), storage })

      await client.initialize()

      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(driftWarnings()).toHaveLength(1) // once at boot, and deduped on the unchanged live apply
    })

    it("is silent when the live gitSha matches expectedGitSha (full-sha)", async () => {
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: FIXTURE_GIT_SHA }
      const client = makeClient({ profile, fetchFunction: fetchReturning(fixture) })
      await client.refresh()
      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(driftWarnings()).toHaveLength(0)
    })

    it('is silent when the manifest omits gitSha (parser defaults it to "")', async () => {
      const noSha = clone(fixture)
      delete noSha.versions.v4.current.gitSha
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "0".repeat(40) }
      const client = makeClient({ profile, fetchFunction: fetchReturning(noSha) })
      await client.refresh()
      expect(client.getCurrentTuple()?.gitSha).toBe("")
      expect(driftWarnings()).toHaveLength(0)
    })

    it("is silent for a profile without expectedGitSha (staging) regardless of gitSha", async () => {
      // Module PROFILE carries no expectedGitSha — the staging posture.
      const client = makeClient({ fetchFunction: fetchReturning(fixture) })
      await client.refresh()
      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(driftWarnings()).toHaveLength(0)
    })
  })

  it("network failure with a cached tuple serves the cache", async () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 123 }
    const { storage } = makeCacheStorage(cached)
    const client = makeClient({ fetchFunction: fetchThrowing(), storage })

    await client.initialize()

    expect(client.getCurrentTuple()?.enclaveUrl).toBe(tuple.enclaveUrl)
    expect(client.getResolutionState()).toMatchObject({
      source: "cache",
      failureMode: "fetch-failed",
      fetchedAt: 123,
    })
  })

  it("network failure with no cache: null tuple, fetch-failed state", async () => {
    vi.useFakeTimers()
    const client = makeClient({ fetchFunction: fetchThrowing() })
    await client.initialize()
    expect(client.getCurrentTuple()).toBeNull()
    expect(client.getResolutionState()).toMatchObject({ source: null, failureMode: "fetch-failed" })
  })

  it("manifest-incompatible (schema v3) keeps serving the cached tuple, fail-closed", async () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 1 }
    const { storage, getCache } = makeCacheStorage(cached)
    const bad = { ...clone(fixture), schemaVersion: "3" }
    const client = makeClient({ fetchFunction: fetchReturning(bad), storage })
    const seen: OxideEnvTuple[] = []

    await client.initialize()
    client.subscribe((t) => seen.push(t))
    await client.refresh()

    expect(client.getCurrentTuple()?.portal).toBe(tuple.portal)
    expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
    // Fail-closed: the bad manifest neither updated the cache nor notified.
    expect(getCache()?.fetchedAt).toBe(1)
    expect(seen).toHaveLength(0)
  })

  it("mainnet: a transient fetch failure does not mask a known-incompatible cached tuple", async () => {
    // hydrate finds the cached tuple incompatible under the prod gate (gitSha
    // mismatch), then the live fetch fails transiently. The actionable
    // "manifest-incompatible" must survive — not be downgraded to "fetch-failed",
    // which the mainnet boot brick ignores, letting a proven-bad build boot quietly.
    vi.useFakeTimers()
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 1 }
    const { storage } = makeCacheStorage(cached)
    const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "1".repeat(40) }
    const client = makeClient({
      profile,
      requireProdSchema: true,
      fetchFunction: fetchThrowing(),
      storage,
    })

    await client.initialize()

    expect(client.getCurrentTuple()).toBeNull()
    expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
  })

  it("pinned version key missing classifies as manifest-incompatible", async () => {
    const client = makeClient({
      profile: { ...PROFILE, version: "v99" },
      fetchFunction: fetchReturning(fixture),
    })
    await client.refresh()
    expect(client.getCurrentTuple()).toBeNull()
    expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
  })

  it("malformed addresses fail closed: no cache write, no notification", async () => {
    const bad = clone(fixture)
    bad.versions.v4.current.portal = "0x1234"
    const { storage, getCache } = makeCacheStorage()
    const client = makeClient({ fetchFunction: fetchReturning(bad), storage })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.refresh()

    expect(client.getCurrentTuple()).toBeNull()
    expect(getCache()).toBeNull()
    expect(seen).toHaveLength(0)
    expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
  })

  it("fetch timeout aborts and classifies as fetch-failed", async () => {
    const hanging: FetchFunction = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const client = makeClient({ fetchFunction: hanging, timeoutMs: 20 })
    await client.refresh()
    expect(client.getCurrentTuple()).toBeNull()
    expect(client.getResolutionState().failureMode).toBe("fetch-failed")
  })

  it("initialize(): cached tuple visible immediately, live fetch applies after (lifecycle)", async () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 5 }
    const { storage } = makeCacheStorage(cached)

    let releaseFetch!: () => void
    const gate = new Promise<void>((r) => (releaseFetch = r))
    const gatedFetch: FetchFunction = async () => {
      await gate
      const rolled = clone(fixture)
      rolled.versions.v4.current.timestamp = "2026-06-01T00:00:00.000Z"
      rolled.versions.v4.current.enclaveUrl = "http://10.9.9.9:8080/rpc"
      return jsonResponse(rolled)
    }
    const client = makeClient({ fetchFunction: gatedFetch, storage })

    const initPromise = client.initialize()
    // Cache hydration is awaited before the live fetch resolves:
    await vi.waitFor(() => expect(client.getCurrentTuple()).not.toBeNull())
    expect(client.getResolutionState().source).toBe("cache")

    releaseFetch()
    await initPromise
    expect(client.getCurrentTuple()?.enclaveUrl).toBe("http://10.9.9.9:8080/rpc")
    expect(client.getResolutionState().source).toBe("live")
  })

  it("double-initialize is a no-op (single underlying lifecycle)", async () => {
    let calls = 0
    const counting: FetchFunction = async () => {
      calls += 1
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: counting })
    await Promise.all([client.initialize(), client.initialize()])
    await client.initialize()
    expect(calls).toBe(1)
  })

  it("boot retry: fetch fails with no cache, a later retry applies without external trigger", async () => {
    vi.useFakeTimers()
    let attempt = 0
    const flaky: FetchFunction = async () => {
      attempt += 1
      if (attempt < 3) throw new Error("blip")
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: flaky })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.initialize()
    expect(client.getCurrentTuple()).toBeNull()

    // Two scheduled retries: the second succeeds and notifies subscribers.
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(client.getCurrentTuple()).not.toBeNull()
    expect(seen).toHaveLength(1)
    expect(client.getResolutionState().source).toBe("live")
  })

  it("no boot retry is scheduled when a cached tuple exists", async () => {
    vi.useFakeTimers()
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 5 }
    const { storage } = makeCacheStorage(cached)
    let calls = 0
    const counting: FetchFunction = async () => {
      calls += 1
      throw new Error("down")
    }
    const client = makeClient({ fetchFunction: counting, storage })

    await client.initialize()
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(calls).toBe(1) // cached tuple = working state; no self-polling
  })

  it("dispose() cancels pending retries — no notification ever fires", async () => {
    vi.useFakeTimers()
    const client = makeClient({ fetchFunction: fetchThrowing() })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    await client.initialize()
    client.dispose()
    await vi.advanceTimersByTimeAsync(600_000)

    expect(seen).toHaveLength(0)
    expect(client.getCurrentTuple()).toBeNull()
  })

  it("dispose() during in-flight fetch ABORTS the request (R14); a late completion neither applies nor notifies; double-dispose is a no-op", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let observedSignal: AbortSignal | undefined
    const gated: FetchFunction = async (_url, init) => {
      observedSignal = init?.signal ?? undefined
      await gate
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: gated })
    const seen: OxideEnvTuple[] = []
    client.subscribe((t) => seen.push(t))

    const refreshing = client.refresh()
    await vi.waitFor(() => expect(observedSignal).toBeDefined())
    expect(observedSignal!.aborted).toBe(false)

    client.dispose()
    client.dispose()
    // The in-flight request was actively cancelled, not just ignored.
    expect(observedSignal!.aborted).toBe(true)

    release()
    await refreshing

    expect(client.getCurrentTuple()).toBeNull()
    expect(seen).toHaveLength(0)
  })

  it("works with a storage lacking the optional cache methods (no cache tier)", async () => {
    const bareStorage = {} as IContractServiceStorage
    const client = makeClient({ fetchFunction: fetchReturning(fixture), storage: bareStorage })
    await client.initialize()
    expect(client.getCurrentTuple()).not.toBeNull()
  })

  it("ignores a cached tuple pinned under a different version key", async () => {
    const { tuple } = extractOxideEnvTuple(fixture, "v4")
    const cached: CachedOxideTuple = { tuple, manifestVersion: "v3", fetchedAt: 5 }
    const { storage } = makeCacheStorage(cached)
    const client = makeClient({ fetchFunction: fetchThrowing(), storage })
    await client.initialize()
    expect(client.getCurrentTuple()).toBeNull()
  })

  it("unsubscribe stops notifications", async () => {
    const rolled = clone(fixture)
    rolled.versions.v4.current.timestamp = "2026-06-01T00:00:00.000Z"
    rolled.versions.v4.current.enclaveUrl = "http://10.4.4.4:8080/rpc"
    const bodies = [clone(fixture), rolled]
    const sequenced: FetchFunction = async () => jsonResponse(bodies.shift())
    const client = makeClient({ fetchFunction: sequenced })
    const seen: OxideEnvTuple[] = []
    const unsubscribe = client.subscribe((t) => seen.push(t))

    await client.refresh()
    unsubscribe()
    await client.refresh()

    expect(seen).toHaveLength(1)
  })

  // ULT-308 manifest-pin: the in-binary address pin must reject a poisoned
  // tuple on EVERY tier — including a cached tuple restored from storage that
  // skips the raw-manifest parse — so a swapped portal cannot ride the cache
  // path onto deposit CREATE2 + the TEE signer.
  describe("manifestPin address pin (ULT-308)", () => {
    const PIN = {
      portal: fixture.versions.v4.current.portal as string,
      token: fixture.shared.token as string,
      l2Token: fixture.versions.v4.current.l2Token as string,
    }

    it("rejects a poisoned CACHED tuple (swapped portal) and applies nothing", async () => {
      const poisoned = extractOxideEnvTuple(fixture, "v4").tuple
      const swapped: OxideEnvTuple = {
        ...poisoned,
        portal: "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4",
      }
      const cached: CachedOxideTuple = { tuple: swapped, manifestVersion: "v4", fetchedAt: 7 }
      const { storage } = makeCacheStorage(cached)
      const client = makeClient({
        profile: { ...PROFILE, manifestPin: PIN },
        fetchFunction: fetchThrowing(),
        storage,
      })

      await client.initialize()

      expect(client.getCurrentTuple()).toBeNull()
      expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
    })

    it("keeps a cached tuple whose addresses match the pin", async () => {
      const { tuple } = extractOxideEnvTuple(fixture, "v4")
      const cached: CachedOxideTuple = { tuple, manifestVersion: "v4", fetchedAt: 7 }
      const { storage } = makeCacheStorage(cached)
      const client = makeClient({
        profile: { ...PROFILE, manifestPin: PIN },
        fetchFunction: fetchThrowing(),
        storage,
      })

      await client.initialize()

      expect(client.getCurrentTuple()?.portal).toBe(PIN.portal)
      expect(client.getResolutionState().source).toBe("cache")
    })

    it("refresh() rejects a LIVE manifest with a swapped portal even without requireProdSchema", async () => {
      const bad = clone(fixture)
      bad.versions.v4.current.portal = "0x37b19a128ee7cd86c674a38aa0976d81a765e4c4"
      const { storage, getCache } = makeCacheStorage()
      const client = makeClient({
        profile: { ...PROFILE, manifestPin: PIN },
        fetchFunction: fetchReturning(bad),
        storage,
      })
      const seen: OxideEnvTuple[] = []
      client.subscribe((t) => seen.push(t))

      await client.refresh()

      expect(client.getCurrentTuple()).toBeNull()
      expect(getCache()).toBeNull()
      expect(seen).toHaveLength(0)
      expect(client.getResolutionState().failureMode).toBe("manifest-incompatible")
    })
  })
})
