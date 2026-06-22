import { describe, it, expect, beforeEach, vi } from "vitest"
import { createHash } from "node:crypto"
import { ok, err } from "neverthrow"

// Env must be set before the handler module (and its transitive constants
// module) evaluates. NETWORK drives the sandbox guard; NETWORK_KEY keys the
// stores. Default to testnet so the probe does real work; the sandbox test
// resets the module registry with NETWORK=sandbox.
process.env.NETWORK = "testnet"
process.env.NETWORK_KEY = "staging-testnet"
process.env.JWK_COMMITTED_TABLE = "test-jwk-committed"
process.env.JWK_PROBE_STATE_TABLE = "test-jwk-probe-state"
process.env.AWS_REGION = "eu-west-2"
process.env.REMOVAL_MIN_PROBES = "3"
process.env.REMOVAL_MIN_ELAPSED_MS = "900000"

const GOOGLE = "https://accounts.google.com"
const APPLE = "https://appleid.apple.com"

// --- Mocks ----------------------------------------------------------------
// Mock the leaf (discovery + fetch + fingerprint), the two stores, and the
// trigger. fingerprint is the REAL deterministic SHA-256 over the sorted set so
// "intended == committed ⇒ no trigger" is asserted against the same function
// the committed fingerprint was produced with.

const resolveJwksUri = vi.fn(async (issuer: string) => `${issuer}/jwks`)
const fetchJwks = vi.fn()
function realFingerprint(ids: string[]): string {
  // Mirror of the leaf's fingerprint so committed fingerprints in fixtures match
  // what the handler computes for an equal set.
  const normalized = [...new Set(ids.map((id: string) => id.toLowerCase()))].sort()
  return createHash("sha256").update(normalized.join("\n")).digest("hex")
}

vi.mock("@obsidion/oidc-jwks", () => ({
  GOOGLE_OIDC_ISSUER: "https://accounts.google.com",
  APPLE_OIDC_ISSUER: "https://appleid.apple.com",
  resolveJwksUri: (issuer: string) => resolveJwksUri(issuer),
  fetchJwks: (uri: string) => fetchJwks(uri),
  fingerprint: (ids: string[]) => realFingerprint(ids),
}))

const getCommitted = vi.fn()
const getAbsence = vi.fn()
const bumpAbsence = vi.fn()
const resetAbsence = vi.fn()

vi.mock("../../src/stores/committedStore.js", () => ({
  getCommitted: (nk: string, issuer: string) => getCommitted(nk, issuer),
}))

vi.mock("../../src/stores/probeStateStore.js", () => ({
  getAbsence: (nk: string, issuer: string) => getAbsence(nk, issuer),
  bumpAbsence: (nk: string, issuer: string, ids: string[], now?: number) =>
    bumpAbsence(nk, issuer, ids, now),
  resetAbsence: (nk: string, issuer: string, ids: string[]) => resetAbsence(nk, issuer, ids),
}))

const triggerCommit = vi.fn(async () => {})
vi.mock("../../src/probe/triggerCommit.js", () => ({
  triggerCommit: () => triggerCommit(),
}))

// The real logger silences itself under NODE_ENV=test, so metric lines never
// reach console. Mock it with spies the metric-emission tests can assert on.
const logLog = vi.fn()
const logError = vi.fn()
vi.mock("../../src/utils/logger.js", () => ({
  logger: {
    log: (...args: unknown[]) => logLog(...args),
    error: (...args: unknown[]) => logError(...args),
    warn: () => {},
  },
}))

const { handler } = await import("../../src/probe/handler.js")

// Helpers to build mock fetchJwks return values (DerivedJwk[]) from id lists.
function jwks(ids: string[]) {
  return ids.map((id) => ({ kty: "RSA", kid: id, n: "n", e: "e", jwk_id: id }))
}

// Default-happy store wiring: both issuers committed to the SAME set the fetch
// returns ⇒ no trigger. Individual tests override per issuer.
function committedEqualsFetched(ids: string[]) {
  getCommitted.mockImplementation(async () => ok({ jwkIds: ids, fingerprint: realFingerprint(ids) }))
  getAbsence.mockImplementation(async () => ok({}))
  fetchJwks.mockImplementation(async () => jwks(ids))
}

beforeEach(() => {
  vi.clearAllMocks()
  resolveJwksUri.mockImplementation(async (issuer: string) => `${issuer}/jwks`)
  getAbsence.mockResolvedValue(ok({}))
  bumpAbsence.mockResolvedValue(ok({}))
  resetAbsence.mockResolvedValue(ok({}))
  triggerCommit.mockResolvedValue(undefined)
})

describe("probe handler", () => {
  it("committed == intended → no trigger; heartbeat emitted", async () => {
    committedEqualsFetched(["0xaa", "0xbb"])

    await handler()

    expect(triggerCommit).not.toHaveBeenCalled()
    const lines = logLog.mock.calls.map((c) => String(c[0]))
    expect(lines.some((l) => l.includes("OIDC_PROBE_METRIC") && l.includes("probe.heartbeat"))).toBe(true)
  })

  it("a new key → trigger fired (once per diverging issuer)", async () => {
    // Google gains a key vs its committed set; Apple unchanged.
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks(["0xaa", "0xbb", "0xcc"]) : jwks(["0xz1"]),
    )
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE
        ? ok({ jwkIds: ["0xaa", "0xbb"], fingerprint: realFingerprint(["0xaa", "0xbb"]) })
        : ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) }),
    )
    getAbsence.mockResolvedValue(ok({}))

    await handler()

    // Exactly one trigger — only Google diverged.
    expect(triggerCommit).toHaveBeenCalledTimes(1)
  })

  it("held removal reaching N (and min-elapsed) → trigger, with no additions", async () => {
    const old = Date.now() - 1_000_000 // well past the 900s grace
    // Google's committed set has k1,k2; fetch returns only k1 (k2 disappeared).
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks(["0xk1"]) : jwks(["0xz1"]),
    )
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE
        ? ok({ jwkIds: ["0xk1", "0xk2"], fingerprint: realFingerprint(["0xk1", "0xk2"]) })
        : ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) }),
    )
    // k2 already absent and now at the threshold after this bump.
    getAbsence.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE ? ok({ "0xk2": { count: 2, firstAbsentAt: old } }) : ok({}),
    )
    bumpAbsence.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE ? ok({ "0xk2": { count: 3, firstAbsentAt: old } }) : ok({}),
    )

    await handler()

    // intended = {k1} (k2 removed) ≠ committed {k1,k2} ⇒ trigger, no additions.
    expect(bumpAbsence).toHaveBeenCalledWith("staging-testnet", GOOGLE, ["0xk2"], undefined)
    expect(triggerCommit).toHaveBeenCalledTimes(1)
  })

  it("held removal below N → NOT removed, no trigger", async () => {
    const recent = Date.now() - 1000
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks(["0xk1"]) : jwks(["0xz1"]),
    )
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE
        ? ok({ jwkIds: ["0xk1", "0xk2"], fingerprint: realFingerprint(["0xk1", "0xk2"]) })
        : ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) }),
    )
    getAbsence.mockResolvedValue(ok({}))
    // First absence ⇒ count 1, below N=3 ⇒ held, intended still {k1,k2}.
    bumpAbsence.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE ? ok({ "0xk2": { count: 1, firstAbsentAt: recent } }) : ok({}),
    )

    await handler()

    expect(triggerCommit).not.toHaveBeenCalled()
  })

  it("cold start (committed ok(null)) → trigger", async () => {
    fetchJwks.mockImplementation(async () => jwks(["0xaa"]))
    getCommitted.mockResolvedValue(ok(null))

    await handler()

    // Both issuers cold ⇒ a trigger for each.
    expect(triggerCommit).toHaveBeenCalledTimes(2)
    // No absence accounting on cold start.
    expect(bumpAbsence).not.toHaveBeenCalled()
  })

  it("committed read err(STORE_ERROR) → NO trigger + probe-failure metric", async () => {
    fetchJwks.mockImplementation(async () => jwks(["0xaa"]))
    getCommitted.mockResolvedValue(err({ code: "STORE_ERROR", message: "store down" }))

    await handler()

    expect(triggerCommit).not.toHaveBeenCalled()
    const lines = logLog.mock.calls.map((c) => String(c[0]))
    expect(lines.some((l) => l.includes("probe.failure"))).toBe(true)
  })

  it("one provider throws → that issuer not advanced (no bumpAbsence), other still evaluated", async () => {
    // Google discovery throws; Apple gains a key ⇒ Apple triggers.
    resolveJwksUri.mockImplementation(async (issuer: string) => {
      if (issuer === GOOGLE) throw new Error("discovery 500")
      return `${issuer}/jwks`
    })
    fetchJwks.mockImplementation(async () => jwks(["0xz1", "0xz2"]))
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === APPLE
        ? ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) })
        : ok({ jwkIds: ["0xnope"], fingerprint: realFingerprint(["0xnope"]) }),
    )
    getAbsence.mockResolvedValue(ok({}))

    await handler()

    // Google never reached the store path.
    expect(getCommitted).not.toHaveBeenCalledWith("staging-testnet", GOOGLE)
    expect(bumpAbsence).not.toHaveBeenCalledWith(
      "staging-testnet",
      GOOGLE,
      expect.anything(),
      expect.anything(),
    )
    // Apple diverged ⇒ exactly one trigger.
    expect(triggerCommit).toHaveBeenCalledTimes(1)
  })

  it("anomaly (count==0) does not increment absence and does not trigger", async () => {
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks([]) : jwks(["0xz1"]),
    )
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      ok({ jwkIds: issuer === GOOGLE ? ["0xk1"] : ["0xz1"], fingerprint: realFingerprint(issuer === GOOGLE ? ["0xk1"] : ["0xz1"]) }),
    )
    getAbsence.mockResolvedValue(ok({}))

    await handler()

    // Empty Google fetch is an anomaly, not an absence: no store read, no bump,
    // no trigger from it. Apple unchanged ⇒ no trigger at all.
    expect(bumpAbsence).not.toHaveBeenCalled()
    expect(triggerCommit).not.toHaveBeenCalled()
    expect(getCommitted).not.toHaveBeenCalledWith("staging-testnet", GOOGLE)
  })

  it("anomaly (count > MAX_KEYS_PER_ISSUER) → no advance, no trigger", async () => {
    const tooMany = Array.from({ length: 11 }, (_, i) => `0x${i}`)
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks(tooMany) : jwks(["0xz1"]),
    )
    getCommitted.mockResolvedValue(ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) }))
    getAbsence.mockResolvedValue(ok({}))

    await handler()

    expect(bumpAbsence).not.toHaveBeenCalled()
    expect(getCommitted).not.toHaveBeenCalledWith("staging-testnet", GOOGLE)
  })

  it("reappeared previously-absent key resets, no removal", async () => {
    // Committed {k1,k2}; fetch returns both again, but k2 was previously absent.
    fetchJwks.mockImplementation(async (uri: string) =>
      uri.startsWith(GOOGLE) ? jwks(["0xk1", "0xk2"]) : jwks(["0xz1"]),
    )
    getCommitted.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE
        ? ok({ jwkIds: ["0xk1", "0xk2"], fingerprint: realFingerprint(["0xk1", "0xk2"]) })
        : ok({ jwkIds: ["0xz1"], fingerprint: realFingerprint(["0xz1"]) }),
    )
    getAbsence.mockImplementation(async (_nk: string, issuer: string) =>
      issuer === GOOGLE ? ok({ "0xk2": { count: 2, firstAbsentAt: Date.now() - 5000 } }) : ok({}),
    )

    await handler()

    expect(resetAbsence).toHaveBeenCalledWith("staging-testnet", GOOGLE, ["0xk2"])
    // Set is unchanged ⇒ no trigger.
    expect(triggerCommit).not.toHaveBeenCalled()
  })
})

describe("probe handler — sandbox", () => {
  it("NETWORK=sandbox → no fetch, no store, no trigger", async () => {
    vi.resetModules()
    process.env.NETWORK = "sandbox"

    // Re-mock for the fresh module registry.
    vi.doMock("@obsidion/oidc-jwks", () => ({
      GOOGLE_OIDC_ISSUER: GOOGLE,
      APPLE_OIDC_ISSUER: APPLE,
      resolveJwksUri,
      fetchJwks,
      fingerprint: realFingerprint,
    }))
    vi.doMock("../../src/stores/committedStore.js", () => ({ getCommitted }))
    vi.doMock("../../src/stores/probeStateStore.js", () => ({
      getAbsence,
      bumpAbsence,
      resetAbsence,
    }))
    vi.doMock("../../src/probe/triggerCommit.js", () => ({ triggerCommit }))

    const sandboxHandler = (await import("../../src/probe/handler.js")).handler
    await sandboxHandler()

    expect(resolveJwksUri).not.toHaveBeenCalled()
    expect(fetchJwks).not.toHaveBeenCalled()
    expect(getCommitted).not.toHaveBeenCalled()
    expect(triggerCommit).not.toHaveBeenCalled()

    process.env.NETWORK = "testnet"
    vi.resetModules()
  })
})
