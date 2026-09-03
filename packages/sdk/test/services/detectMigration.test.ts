/**
 * Unit spec for `IntraRollupMigrationService.detectMigration` — manifest fetch + cached-tuple
 * diff, no sandbox. The manifest shapes mirror the oxide env registry schema v3 (staging.json).
 */

// TODO: This is a placeholder until the config service ships and we cna use that.
import { describe, expect, it } from "vitest"

import { IntraRollupMigrationService } from "../../src/index.js"

const MANIFEST_URL = "https://example.test/staging.json"
const VERSION = "v5"

const PORTAL_A = "0x" + "aa".repeat(20)
const PORTAL_B = "0x" + "bb".repeat(20)
const L2_TOKEN_A = "0x" + "01".repeat(32)
const L2_TOKEN_B = "0x" + "02".repeat(32)

function entry(overrides: { portal: string; l2Token: string; timestamp: string }) {
  return {
    version: VERSION,
    gitSha: "deadbeef",
    timestamp: overrides.timestamp,
    portal: overrides.portal,
    l2Token: overrides.l2Token,
    enclaveUrl: "https://tee.example.test/rpc",
    pcr0: "0x" + "dd".repeat(48),
    rollupVersion: "7",
  }
}

function manifest(
  overrides: { portal: string; l2Token: string; timestamp: string },
  history?: Array<{ portal: string; l2Token: string; timestamp: string }>,
) {
  return {
    schemaVersion: "3",
    shared: { token: "0x" + "cc".repeat(20) },
    versions: {
      [VERSION]: {
        current: entry(overrides),
        ...(history ? { history: history.map(entry) } : {}),
      },
    },
  }
}

function fetchReturning(body: unknown): typeof fetch {
  return (async () =>
    ({ ok: true, status: 200, json: async () => body } as Response)) as typeof fetch
}

function mapCache() {
  const map = new Map<string, string>()
  return {
    get: (k: string) => map.get(k) ?? null,
    set: (k: string, v: string) => void map.set(k, v),
  }
}

const TUPLE_A = { portal: PORTAL_A, l2Token: L2_TOKEN_A, timestamp: "2026-08-01T00:00:00Z" }
const TUPLE_B = { portal: PORTAL_B, l2Token: L2_TOKEN_B, timestamp: "2026-08-15T00:00:00Z" }
const TUPLE_C = {
  portal: "0x" + "ee".repeat(20),
  l2Token: "0x" + "03".repeat(32),
  timestamp: "2026-08-20T00:00:00Z",
}

describe("IntraRollupMigrationService.detectMigration", () => {
  it("baselines silently on first run", async () => {
    const cache = mapCache()
    const detection = await IntraRollupMigrationService.detectMigration({
      manifestUrl: MANIFEST_URL,
      version: VERSION,
      cache,
      fetchImpl: fetchReturning(manifest(TUPLE_A)),
    })
    expect(detection.changed).toBe(false)
    expect(detection.previous).toBeUndefined()
    expect(detection.current.portal).toBe(PORTAL_A)
  })

  it("reports no change while the deployment holds", async () => {
    const cache = mapCache()
    const detect = (timestamp: string) =>
      IntraRollupMigrationService.detectMigration({
        manifestUrl: MANIFEST_URL,
        version: VERSION,
        cache,
        fetchImpl: fetchReturning(manifest({ ...TUPLE_A, timestamp })),
      })
    await detect("2026-08-01T00:00:00Z")
    const second = await detect("2026-08-02T00:00:00Z")
    expect(second.changed).toBe(false)
  })

  it("reports a roll with the retiring coordinates intact until acknowledged", async () => {
    const cache = mapCache()
    const detect = (m: { portal: string; l2Token: string; timestamp: string }) =>
      IntraRollupMigrationService.detectMigration({
        manifestUrl: MANIFEST_URL,
        version: VERSION,
        cache,
        fetchImpl: fetchReturning(manifest(m)),
      })
    await detect(TUPLE_A)

    const rolled = await detect(TUPLE_B)
    expect(rolled.changed).toBe(true)
    expect(rolled.previous?.portal).toBe(PORTAL_A)
    expect(rolled.previous?.l2Token).toBe(L2_TOKEN_A)
    expect(rolled.current.portal).toBe(PORTAL_B)

    // Unacknowledged: a re-detect still reports the roll with the OLD coordinates — the drain's
    // inputs must survive an app restart between detection and migration.
    const again = await detect(TUPLE_B)
    expect(again.changed).toBe(true)
    expect(again.previous?.portal).toBe(PORTAL_A)

    await again.acknowledge()
    const after = await detect(TUPLE_B)
    expect(after.changed).toBe(false)
  })

  it("ignores a manifest older than the baseline (stale CDN read)", async () => {
    const cache = mapCache()
    const detect = (m: { portal: string; l2Token: string; timestamp: string }) =>
      IntraRollupMigrationService.detectMigration({
        manifestUrl: MANIFEST_URL,
        version: VERSION,
        cache,
        fetchImpl: fetchReturning(manifest(m)),
      })
    await detect(TUPLE_B)

    // An old tuple with a DIFFERENT portal must not read as a migration.
    const stale = await detect(TUPLE_A)
    expect(stale.changed).toBe(false)
    expect(stale.current.portal).toBe(PORTAL_B)

    // And it must not have rolled the baseline backwards.
    const fresh = await detect(TUPLE_B)
    expect(fresh.changed).toBe(false)
  })

  it("throws on a failed fetch", async () => {
    const fetchImpl = (async () => ({ ok: false, status: 503 } as Response)) as typeof fetch
    await expect(
      IntraRollupMigrationService.detectMigration({
        manifestUrl: MANIFEST_URL,
        version: VERSION,
        cache: mapCache(),
        fetchImpl,
      }),
    ).rejects.toThrow(/manifest fetch failed \(503\)/)
  })
})

describe("IntraRollupMigrationService.detectHistoricDeployments", () => {
  it("returns current plus the retired tuples, empty when history is absent", async () => {
    const bare = await IntraRollupMigrationService.detectHistoricDeployments({
      manifestUrl: MANIFEST_URL,
      version: VERSION,
      fetchImpl: fetchReturning(manifest(TUPLE_B)),
    })
    expect(bare.current.portal).toBe(PORTAL_B)
    expect(bare.historic).toEqual([])

    const rolled = await IntraRollupMigrationService.detectHistoricDeployments({
      manifestUrl: MANIFEST_URL,
      version: VERSION,
      fetchImpl: fetchReturning(manifest(TUPLE_B, [TUPLE_A])),
    })
    expect(rolled.current.portal).toBe(PORTAL_B)
    expect(rolled.historic).toHaveLength(1)
    expect(rolled.historic[0]!.portal).toBe(PORTAL_A)
    expect(rolled.historic[0]!.l2Token).toBe(L2_TOKEN_A)
  })

  it("keeps every retired deployment after two rolls (A → B → C)", async () => {
    const twice = await IntraRollupMigrationService.detectHistoricDeployments({
      manifestUrl: MANIFEST_URL,
      version: VERSION,
      fetchImpl: fetchReturning(manifest(TUPLE_C, [TUPLE_B, TUPLE_A])),
    })
    expect(twice.current.portal).toBe(TUPLE_C.portal)
    // Funds stuck on A must still be probed once the app is on C.
    expect(twice.historic.map((t) => t.portal)).toEqual([PORTAL_B, PORTAL_A])
  })

  it("throws on a failed fetch", async () => {
    const fetchImpl = (async () => ({ ok: false, status: 500 } as Response)) as typeof fetch
    await expect(
      IntraRollupMigrationService.detectHistoricDeployments({
        manifestUrl: MANIFEST_URL,
        version: VERSION,
        fetchImpl,
      }),
    ).rejects.toThrow(/manifest fetch failed \(500\)/)
  })
})

describe("IntraRollupMigrationService.detectHistoricDeployments — v4 portal pin", () => {
  const V4_URL = "https://example.test/staging.v4.json"
  const deployment = (label: string, portal: string, l2Token: string, rollupVersion = "7") => ({
    schemaVersion: "1",
    label,
    portal,
    l2Token,
    deployedAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    gitSha: "deadbeef",
    rollupVersion,
    chainId: "31337",
    token: "0x" + "cc".repeat(20),
    enclaveUrl: "https://tee.example.test/rpc",
    pcr0: "0x" + "dd".repeat(48),
  })
  const v4 = {
    schemaVersion: "4",
    deployments: [
      deployment("a", PORTAL_A, L2_TOKEN_A),
      deployment("b", PORTAL_B, L2_TOKEN_B),
      deployment("other", "0x" + "ee".repeat(20), "0x" + "0e".repeat(32), "8"),
    ],
  }

  it("returns the pinned entry and the other same-rollup entries", async () => {
    const found = await IntraRollupMigrationService.detectHistoricDeployments({
      manifestUrl: V4_URL,
      version: "b",
      portal: PORTAL_B,
      fetchImpl: fetchReturning(v4),
    })
    expect(found.current.portal).toBe(PORTAL_B)
    expect(found.current.version).toBe("b")
    expect(found.historic.map((t) => t.portal)).toEqual([PORTAL_A])
  })
})
