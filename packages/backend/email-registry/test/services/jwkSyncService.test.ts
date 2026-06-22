import { describe, it, expect, beforeEach, vi } from "vitest"
import type { DerivedJwk } from "@obsidion/oidc-jwks"

const GOOGLE = "https://accounts.google.com"
const APPLE = "https://appleid.apple.com"
const NETWORK = "test-net"

// jwk_ids must be valid hex — the service calls BigInt(id) when committing.
const K1 = "0x01"
const K2 = "0x02"
const K3 = "0x03"
const A1 = "0x0a1"
const A2 = "0x0a2"
const APPLE_DEFAULT = "0x0aded"

// ---- Mocks -----------------------------------------------------------------
//
// The leaf is mocked for discovery + fetch (network), but `fingerprint` uses the
// REAL implementation so the change-gate is exercised faithfully (a wrong-but-
// self-consistent fake would hide ordering/dedupe bugs).
//
// Everything referenced inside a vi.mock factory lives in this vi.hoisted block
// so it is initialized before the (hoisted) factories run. The stores are faked
// by small in-memory maps, so a multi-run remove-safe sequence behaves like the
// real DynamoDB stores across calls.

const h = vi.hoisted(() => {
  const committed = new Map<string, { jwkIds: string[]; fingerprint: string }>()
  const absences = new Map<string, Record<string, { count: number; firstAbsentAt: number }>>()
  const state = { committedUnreachable: false, putCommittedFails: false }

  const ckey = (network: string, issuer: string) => `${network}#${issuer}`

  const resolveJwksUri = vi.fn<[string], Promise<string>>()
  const fetchJwks = vi.fn()

  const getCommitted = vi.fn(async (network: string, issuer: string) => {
    if (state.committedUnreachable) {
      return { isOk: () => false, isErr: () => true, error: { code: "STORE_ERROR", message: "down" } }
    }
    const value = committed.get(ckey(network, issuer)) ?? null
    return { isOk: () => true, isErr: () => false, value }
  })

  const putCommitted = vi.fn(
    async (network: string, issuer: string, jwkIds: string[], fingerprint: string) => {
      if (state.putCommittedFails) {
        return {
          isOk: () => false,
          isErr: () => true,
          error: { code: "STORE_ERROR", message: "write down" },
        }
      }
      committed.set(ckey(network, issuer), { jwkIds, fingerprint })
      return { isOk: () => true, isErr: () => false, value: undefined }
    },
  )

  const getAbsence = vi.fn(async (network: string, issuer: string) => ({
    isOk: () => true,
    isErr: () => false,
    value: { ...(absences.get(ckey(network, issuer)) ?? {}) },
  }))

  const bumpAbsence = vi.fn(
    async (network: string, issuer: string, ids: string[], now: number) => {
      const cur = { ...(absences.get(ckey(network, issuer)) ?? {}) }
      for (const id of ids) {
        const prev = cur[id]
        cur[id] = prev
          ? { count: prev.count + 1, firstAbsentAt: prev.firstAbsentAt }
          : { count: 1, firstAbsentAt: now }
      }
      absences.set(ckey(network, issuer), cur)
      return { isOk: () => true, isErr: () => false, value: cur }
    },
  )

  const resetAbsence = vi.fn(async (network: string, issuer: string, ids: string[]) => {
    const cur = { ...(absences.get(ckey(network, issuer)) ?? {}) }
    for (const id of ids) delete cur[id]
    absences.set(ckey(network, issuer), cur)
    return { isOk: () => true, isErr: () => false, value: cur }
  })

  const clearOnCommit = vi.fn(async (network: string, issuer: string) => {
    absences.set(ckey(network, issuer), {})
    return { isOk: () => true, isErr: () => false, value: undefined }
  })

  const addJwkId = vi.fn(async () => ({ isOk: () => true, isErr: () => false, value: undefined }))
  const removeJwkId = vi.fn(async () => ({ isOk: () => true, isErr: () => false, value: undefined }))

  return {
    committed,
    absences,
    state,
    ckey,
    resolveJwksUri,
    fetchJwks,
    getCommitted,
    putCommitted,
    getAbsence,
    bumpAbsence,
    resetAbsence,
    clearOnCommit,
    addJwkId,
    removeJwkId,
  }
})

vi.mock("@obsidion/oidc-jwks", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/oidc-jwks")>("@obsidion/oidc-jwks")
  return { ...actual, resolveJwksUri: h.resolveJwksUri, fetchJwks: h.fetchJwks }
})

vi.mock("../../src/stores/committedStore.js", () => ({
  getCommitted: h.getCommitted,
  putCommitted: h.putCommitted,
}))

vi.mock("../../src/stores/probeStateStore.js", () => ({
  getAbsence: h.getAbsence,
  bumpAbsence: h.bumpAbsence,
  resetAbsence: h.resetAbsence,
  clearOnCommit: h.clearOnCommit,
}))

vi.mock("../../src/registryStore.js", () => ({
  default: { addJwkId: h.addJwkId, removeJwkId: h.removeJwkId },
}))

// Local aliases so the test bodies read naturally.
const { committed, absences, state, ckey } = h
const { resolveJwksUri, fetchJwks } = h
const { getCommitted, putCommitted } = h

// Imported AFTER the mocks so the service binds to them.
const { JWKSyncService } = await import("../../src/services/JWKSyncService.js")
const { fingerprint } = await import("@obsidion/oidc-jwks")

// ---- Helpers ---------------------------------------------------------------

// Minimal DerivedJwk whose `jwk_id` is the only field the service reads.
function jwk(id: string): DerivedJwk {
  return { kty: "RSA", kid: id, n: "n", e: "AQAB", jwk_id: id as `0x${string}` }
}

// A stub server: only setIssuerJwks + networkId are used by the service.
function makeServer() {
  const setIssuerJwks =
    vi.fn<[string | bigint, bigint[], unknown?], Promise<void>>(async () => undefined)
  const server = { setIssuerJwks, networkId: "9999" }
  return { server, setIssuerJwks }
}

// Sorted set of bigints (as strings) for order-insensitive on-chain arg asserts.
function bigStrings(ids: string[]): string[] {
  return ids.map((i) => String(BigInt(i))).sort()
}

// Seed the committed store as if a prior confirmed commit landed `ids` for `issuer`.
function seedCommitted(issuer: string, ids: string[]) {
  const norm = [...new Set(ids.map((i) => i.toLowerCase()))].sort()
  committed.set(ckey(NETWORK, issuer), { jwkIds: norm, fingerprint: fingerprint(norm) })
}

// Per-issuer fetch stub. Apple defaults to a single stable key so Google-only
// scenarios don't accidentally drive an Apple commit.
function stubFetch(map: Record<string, DerivedJwk[] | Error>) {
  resolveJwksUri.mockImplementation(async (issuer) => `https://jwks/${issuer}`)
  fetchJwks.mockImplementation(async (uri) => {
    const issuer = uri.replace("https://jwks/", "")
    const v = map[issuer]
    if (v === undefined) return [jwk(APPLE_DEFAULT)]
    if (v instanceof Error) throw v
    return v
  })
}

beforeEach(() => {
  committed.clear()
  absences.clear()
  state.committedUnreachable = false
  state.putCommittedFails = false
  vi.clearAllMocks()
  // Apple is a no-op by default (committed == its default fetch), so Google-only
  // scenarios don't drive a stray Apple commit. Apple-focused tests re-seed it.
  seedCommitted(APPLE, [APPLE_DEFAULT])
})

const FIXED_NOW = 1_000_000
const cfg = { absenceThreshold: 3, minElapsedMs: 15 * 60 * 1000, now: () => FIXED_NOW }

describe("JWKSyncService — change gate", () => {
  it("unchanged set → zero on-chain calls, fingerprint unchanged", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    seedCommitted(APPLE, [A1])
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)], [APPLE]: [jwk(A1)] })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).not.toHaveBeenCalled()
    expect(result.added).toEqual([])
    expect(result.removed).toEqual([])
    expect(result.alerts).toEqual([])
    expect(committed.get(ckey(NETWORK, GOOGLE))!.fingerprint).toBe(fingerprint([K1, K2]))
  })

  it("new key → immediate union commit + fingerprint update", async () => {
    seedCommitted(GOOGLE, [K1])
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)] })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).toHaveBeenCalledTimes(1)
    const [issuerArg, idsArg] = setIssuerJwks.mock.calls[0]
    expect(issuerArg).toBe(GOOGLE)
    expect((idsArg as bigint[]).map(String).sort()).toEqual(bigStrings([K1, K2]))
    expect(result.issuers.find((o) => o.issuer === GOOGLE)!.added).toEqual([K2])
    expect(committed.get(ckey(NETWORK, GOOGLE))!.fingerprint).toBe(fingerprint([K1, K2]))
  })

  it("cold start (no committed) → commits fetched set", async () => {
    stubFetch({ [GOOGLE]: [jwk(K1)] })
    const { server, setIssuerJwks } = makeServer()

    await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).toHaveBeenCalledTimes(1)
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1])
  })
})

describe("JWKSyncService — remove-safe (R15)", () => {
  it("absent 1..N−1 → held (no removal, no tx)", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    stubFetch({ [GOOGLE]: [jwk(K1)] }) // K2 absent

    // Two runs (count 1, then 2) — still below threshold 3.
    for (let run = 0; run < 2; run++) {
      const { server, setIssuerJwks } = makeServer()
      const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()
      expect(setIssuerJwks).not.toHaveBeenCalled()
      expect(result.removed).toEqual([])
    }
    expect(absences.get(ckey(NETWORK, GOOGLE))![K2].count).toBe(2)
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1, K2])
  })

  it("absent N + elapsed + absent-in-fetch → removed", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    stubFetch({ [GOOGLE]: [jwk(K1)] }) // K2 absent every run

    // Two runs bump to count 2 (firstAbsentAt = FIXED_NOW).
    for (let run = 0; run < 2; run++) {
      const { server } = makeServer()
      await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()
    }
    // Third run: count reaches 3 AND now − firstAbsentAt ≥ minElapsed → remove.
    const laterCfg = { ...cfg, now: () => FIXED_NOW + 20 * 60 * 1000 }
    const { server, setIssuerJwks } = makeServer()
    const result = await new JWKSyncService(server as never, NETWORK, laterCfg).syncJwkKeys()

    expect(setIssuerJwks).toHaveBeenCalledTimes(1)
    const [, idsArg] = setIssuerJwks.mock.calls[0]
    expect((idsArg as bigint[]).map(String)).toEqual(bigStrings([K1]))
    expect(result.removed).toEqual([K2])
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1])
    expect(absences.get(ckey(NETWORK, GOOGLE))).toEqual({})
  })

  it("aged past N but NOT elapsed → held", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    stubFetch({ [GOOGLE]: [jwk(K1)] })
    // count gate trivially satisfied (threshold 1) but the time gate stays shut.
    const tightCfg = { absenceThreshold: 1, minElapsedMs: 60 * 60 * 1000, now: () => FIXED_NOW }
    const { server, setIssuerJwks } = makeServer()
    const result = await new JWKSyncService(server as never, NETWORK, tightCfg).syncJwkKeys()
    expect(setIssuerJwks).not.toHaveBeenCalled()
    expect(result.removed).toEqual([])
  })

  it("reappears before N → counter resets, never removed", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    // Runs 1+2: K2 absent (count → 2).
    stubFetch({ [GOOGLE]: [jwk(K1)] })
    for (let run = 0; run < 2; run++) {
      const { server } = makeServer()
      await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()
    }
    expect(absences.get(ckey(NETWORK, GOOGLE))![K2].count).toBe(2)

    // Run 3: K2 reappears → reset.
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)] })
    const { server, setIssuerJwks } = makeServer()
    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()
    expect(setIssuerJwks).not.toHaveBeenCalled() // unchanged vs committed
    expect(result.removed).toEqual([])
    expect(absences.get(ckey(NETWORK, GOOGLE))![K2]).toBeUndefined()
  })
})

describe("JWKSyncService — add + remove in one run", () => {
  it("{K1,K2}→{K2,K3}: commits union {K1,K2,K3} now, K1 ages out", async () => {
    seedCommitted(GOOGLE, [K1, K2])
    stubFetch({ [GOOGLE]: [jwk(K2), jwk(K3)] }) // K3 added, K1 absent

    const { server, setIssuerJwks } = makeServer()
    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    // K3 added immediately; K1 only a candidate removal (count 1 < 3) → still in set.
    expect(setIssuerJwks).toHaveBeenCalledTimes(1)
    const [, idsArg] = setIssuerJwks.mock.calls[0]
    expect((idsArg as bigint[]).map(String).sort()).toEqual(bigStrings([K1, K2, K3]))
    expect(result.added).toContain(K3)
    expect(result.removed).toEqual([])
    // committed updated to the union; absence cleared on commit, so K1 re-accumulates
    // from scratch on later runs.
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1, K2, K3])
    expect(absences.get(ckey(NETWORK, GOOGLE))).toEqual({})
  })
})

describe("JWKSyncService — fail-safe (R4)", () => {
  it("empty {keys:[]} → skip + alert, no commit, committed untouched", async () => {
    seedCommitted(GOOGLE, [K1])
    stubFetch({ [GOOGLE]: [] })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).not.toHaveBeenCalled()
    const g = result.issuers.find((o) => o.issuer === GOOGLE)!
    expect(g.skipped).toBe(true)
    expect(g.alerts.length).toBe(1)
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1])
    expect(absences.get(ckey(NETWORK, GOOGLE))).toBeUndefined()
  })

  it("partial 200 (3→2) → held via remove-safe, NOT an anomaly", async () => {
    seedCommitted(GOOGLE, [K1, K2, K3])
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)] }) // K3 gone, still a healthy 200
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    const g = result.issuers.find((o) => o.issuer === GOOGLE)!
    expect(g.skipped).toBe(false) // not treated as an anomaly
    expect(setIssuerJwks).not.toHaveBeenCalled() // held, not removed yet
    expect(g.removed).toEqual([])
    expect(absences.get(ckey(NETWORK, GOOGLE))![K3].count).toBe(1)
  })

  it(">MAX_KEYS_PER_ISSUER (11) → skip + alert", async () => {
    seedCommitted(GOOGLE, [K1])
    const eleven = Array.from({ length: 11 }, (_, i) => jwk("0x" + (0x100 + i).toString(16)))
    stubFetch({ [GOOGLE]: eleven })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).not.toHaveBeenCalled()
    expect(result.issuers.find((o) => o.issuer === GOOGLE)!.skipped).toBe(true)
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1])
  })

  it("one provider throws → the other still commits", async () => {
    seedCommitted(GOOGLE, [K1])
    seedCommitted(APPLE, [A1])
    stubFetch({
      [GOOGLE]: new Error("5xx upstream"),
      [APPLE]: [jwk(A1), jwk(A2)], // Apple gains a key
    })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    // Google skipped (and untouched); Apple committed.
    expect(result.issuers.find((o) => o.issuer === GOOGLE)!.skipped).toBe(true)
    expect(committed.get(ckey(NETWORK, GOOGLE))!.jwkIds).toEqual([K1])
    const appleCalls = setIssuerJwks.mock.calls.filter((c) => c[0] === APPLE)
    expect(appleCalls.length).toBe(1)
    expect(committed.get(ckey(NETWORK, APPLE))!.jwkIds).toEqual([A1, A2].map((i) => i.toLowerCase()).sort())
  })
})

describe("JWKSyncService — idempotent backfill (C2)", () => {
  it("on-chain set already matches but committed fingerprint stale → 0 txs, fingerprint written", async () => {
    // Simulate a crash after confirm: committed has the right id SET but a stale
    // fingerprint (e.g. an empty string from a partial write).
    committed.set(ckey(NETWORK, GOOGLE), { jwkIds: [K1, K2], fingerprint: "STALE" })
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)] })
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).not.toHaveBeenCalled()
    expect(result.added).toEqual([])
    expect(result.removed).toEqual([])
    expect(committed.get(ckey(NETWORK, GOOGLE))!.fingerprint).toBe(fingerprint([K1, K2]))
  })
})

describe("JWKSyncService — store error (B3)", () => {
  it("getCommitted unreachable → skip + alert, no guess, no commit", async () => {
    stubFetch({ [GOOGLE]: [jwk(K1)], [APPLE]: [jwk(A1)] })
    state.committedUnreachable = true
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    expect(setIssuerJwks).not.toHaveBeenCalled()
    expect(result.issuers.every((o) => o.skipped)).toBe(true)
    expect(result.alerts.length).toBe(2) // both issuers alert
    expect(putCommitted).not.toHaveBeenCalled() // nothing written
  })

  it("putCommitted failure after confirm → alert but on-chain write already happened", async () => {
    seedCommitted(GOOGLE, [K1])
    stubFetch({ [GOOGLE]: [jwk(K1), jwk(K2)] })
    state.putCommittedFails = true
    const { server, setIssuerJwks } = makeServer()

    const result = await new JWKSyncService(server as never, NETWORK, cfg).syncJwkKeys()

    // The tx still fired (cannot un-send it); the failed mirror is alerted, not fatal.
    expect(setIssuerJwks).toHaveBeenCalledTimes(1)
    const g = result.issuers.find((o) => o.issuer === GOOGLE)!
    expect(g.committed).toBe(true)
    expect(g.alerts.some((a) => a.includes("committed store write failed"))).toBe(true)
  })
})
