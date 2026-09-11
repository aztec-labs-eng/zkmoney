import { EventEmitter } from "node:events"
import type pg from "pg"
import { describe, expect, it, vi } from "vitest"
import {
  EnvironmentRegistry,
  parseRegistry,
  verifiedPoolConfig,
  type DatabaseSecret,
  type EnvironmentConfig,
} from "../src/registry.js"

const configs: EnvironmentConfig[] = ["staging", "production"].map((id) => ({
  id,
  label: id,
  enabled: true,
  reportEnvironment: id as "staging" | "production",
  region: "eu-west-2",
  parameter: `/readers/${id}`,
}))
const credential = (version = "1"): DatabaseSecret => ({
  version,
  connectionString: "postgres://reader:private-password@db.internal/reports",
  ca: "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----",
})
class FakePool extends EventEmitter {
  totalCount = 0
  idleCount = 0
  waitingCount = 0
  failure = false
  gate?: Promise<void>
  end = vi.fn(async () => {})
  query = vi.fn(async (_sql: string, values?: unknown[]) => {
    if (this.failure)
      throw Object.assign(new Error("private backend diagnostic"), { code: "08006" })
    await this.gate
    return {
      rows: values
        ? [{ id: "1", title: String(values[0]), report_environment: String(values[0]) }]
        : [{}],
    }
  })
}
function setup() {
  const versions = { staging: "1", production: "1" }
  const read = vi.fn(async (config: EnvironmentConfig) =>
    credential(versions[config.id as keyof typeof versions]),
  )
  const pools: FakePool[] = []
  const observations: unknown[] = []
  const registry = new EnvironmentRegistry(
    configs,
    { read },
    Buffer.alloc(32, 4),
    (event) => observations.push(event),
    () => {
      const pool = new FakePool()
      pools.push(pool)
      return pool as unknown as pg.Pool
    },
    0,
  )
  return { registry, read, pools, versions, observations }
}

describe("environment registry", () => {
  it("is lazy, owns config and never exposes database configuration", async () => {
    const fixture = setup()
    expect(fixture.pools).toHaveLength(0)
    const environments = await fixture.registry.environments()
    expect(fixture.pools).toHaveLength(2)
    expect(environments.every((environment) => environment.availability === "ready")).toBe(true)
    expect(JSON.stringify(environments)).not.toMatch(
      /db\.internal|private-password|readers|roleArn|region/,
    )
    expect(() => fixture.registry.sources("missing")).toThrow("not_found")
    await expect(
      fixture.registry.use("staging", "missing", (source) => source.get("1")),
    ).rejects.toThrow("not_found")
    await fixture.registry.close()
  })
  it("binds the verified classification separately from the browser environment ID", async () => {
    const config = [{ ...configs[0], id: "preview" }]
    const pool = new FakePool()
    const registry = new EnvironmentRegistry(
      config,
      { read: async () => credential() },
      Buffer.alloc(32),
      undefined,
      () => pool as unknown as pg.Pool,
    )
    config[0].reportEnvironment = "production"
    const detail = await registry.use("preview", "error-reports", (source) => source.get("1"))
    expect(detail?.environment).toBe("preview")
    expect(detail?.title).toBe("staging")
    await registry.close()
  })
  it("rotates only the changed environment and drains its active operations", async () => {
    const fixture = setup()
    await fixture.registry.environments()
    let release!: () => void
    fixture.pools[0].gate = new Promise<void>((done) => {
      release = done
    })
    const active = fixture.registry.use("staging", "error-reports", (source) => source.get("1"))
    await vi.waitFor(() => expect(fixture.pools[0].query).toHaveBeenCalledTimes(2))
    fixture.versions.staging = "2"
    const next = await fixture.registry.use("staging", "error-reports", (source) => source.get("1"))
    expect(next?.environment).toBe("staging")
    expect(fixture.pools).toHaveLength(3)
    expect(fixture.pools[0].end).not.toHaveBeenCalled()
    expect(fixture.pools[1].end).not.toHaveBeenCalled()
    release()
    await active
    expect(fixture.pools[0].end).toHaveBeenCalledOnce()
    await fixture.registry.close()
  })
  it("keeps an outage or credential refresh failure local and reports fixed observations", async () => {
    const fixture = setup()
    await fixture.registry.environments()
    fixture.pools[0].failure = true
    const status = await fixture.registry.environments()
    expect(status.map((environment) => environment.availability)).toEqual(["unavailable", "ready"])
    await expect(
      fixture.registry.use("staging", "error-reports", (source) => source.get("1")),
    ).rejects.toThrow("unavailable")
    expect(
      (await fixture.registry.use("production", "error-reports", (source) => source.get("1")))
        ?.environment,
    ).toBe("production")
    fixture.read.mockImplementation(async (config) => {
      if (config.id === "staging") throw new Error("secret leaked by provider")
      return credential()
    })
    await expect(
      fixture.registry.use("staging", "error-reports", (source) => source.get("1")),
    ).rejects.toThrow("unavailable")
    expect(fixture.pools[0].end).toHaveBeenCalledOnce()
    expect(JSON.stringify(fixture.observations)).not.toMatch(/diagnostic|password|secret|reader/)
    await fixture.registry.close()
  })
  it("maps server statement cancellation to a fixed timeout code", async () => {
    const fixture = setup()
    await fixture.registry.environments()
    fixture.pools[0].query.mockRejectedValueOnce(
      Object.assign(new Error("private SQL text"), { code: "57014" }),
    )
    await expect(
      fixture.registry.use("staging", "error-reports", (source) => source.get("1")),
    ).rejects.toMatchObject({ code: "query_timeout", status: 503 })
    await fixture.registry.close()
  })
  it("rejects disabled environments and duplicate registry identities", async () => {
    expect(() => parseRegistry(JSON.stringify([configs[0], configs[0]]))).toThrow()
    const registry = new EnvironmentRegistry(
      [{ ...configs[0], enabled: false }],
      { read: async () => credential() },
      Buffer.alloc(32),
    )
    expect((await registry.environments())[0].availability).toBe("disabled")
    expect(() => registry.sources("staging")).toThrow("forbidden")
    await registry.close()
  })
})

describe("database TLS policy", () => {
  it("uses certificate verification, private read timeout and three connections", () => {
    expect(verifiedPoolConfig(credential())).toMatchObject({
      ssl: { rejectUnauthorized: true, ca: credential().ca },
      max: 3,
      statement_timeout: 3000,
      connectionTimeoutMillis: 3000,
      options: "-c default_transaction_read_only=on",
    })
  })
  it.each([
    "sslmode=disable",
    "sslmode=require",
    "sslmode=no-verify",
    "sslrootcert=/tmp/other",
    "sslcert=client",
    "uselibpqcompat=true",
    "options=-c%20statement_timeout%3D0",
    "statement_timeout=0",
  ])("refuses connection string overrides: %s", (query) => {
    expect(() =>
      verifiedPoolConfig({
        ...credential(),
        connectionString: credential().connectionString + "?" + query,
      }),
    ).toThrow()
  })
})

it("bounds a stalled credential lookup without delaying another environment's queries", async () => {
  vi.useFakeTimers()
  const pool = new FakePool()
  const registry = new EnvironmentRegistry(
    configs,
    {
      read: (config) =>
        config.id === "staging" ? new Promise(() => {}) : Promise.resolve(credential()),
    },
    Buffer.alloc(32),
    undefined,
    () => pool as unknown as pg.Pool,
  )
  try {
    const failed = expect(
      registry.use("staging", "error-reports", (source) => source.get("1")),
    ).rejects.toThrow("unavailable")
    expect(
      (await registry.use("production", "error-reports", (source) => source.get("1")))?.environment,
    ).toBe("production")
    await vi.advanceTimersByTimeAsync(5000)
    await failed
  } finally {
    await registry.close()
    vi.useRealTimers()
  }
})
