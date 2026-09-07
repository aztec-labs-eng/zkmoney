import { Pool as NeonPool } from "@neondatabase/serverless"
import pg from "pg"
import { describe, expect, it } from "vitest"
import { closeDb, createDb, isNeonUrl } from "../src/api/db"

describe("postgres driver selection", () => {
  it("detects Neon URLs by hostname", () => {
    expect(isNeonUrl("postgresql://user:pw@ep-cool-lab-123456.us-east-2.aws.neon.tech/db")).toBe(
      true,
    )
    expect(
      isNeonUrl("postgresql://user:pw@ep-cool-lab-123456-pooler.us-east-2.aws.neon.tech/db"),
    ).toBe(true)
    expect(isNeonUrl("postgresql://user:pw@db.example.com:5432/db")).toBe(false)
    expect(isNeonUrl("postgresql://user:pw@localhost:5432/db")).toBe(false)
    expect(isNeonUrl("not a url")).toBe(false)
  })

  it("uses the Neon serverless driver for Neon URLs and node-postgres otherwise", async () => {
    const neon = await createDb({
      databaseUrl: "postgresql://user:pw@ep-x-1.us-east-2.aws.neon.tech/db",
      sqlitePath: ":memory:",
    })
    expect(neon.kind).toBe("postgres")
    if (neon.kind === "postgres") expect(neon.pool).toBeInstanceOf(NeonPool)
    await closeDb(neon)

    const plain = await createDb({
      databaseUrl: "postgresql://user:pw@localhost:5432/db",
      sqlitePath: ":memory:",
    })
    expect(plain.kind).toBe("postgres")
    if (plain.kind === "postgres") {
      expect(plain.pool).toBeInstanceOf(pg.Pool)
      expect(plain.pool).not.toBeInstanceOf(NeonPool)
    }
    await closeDb(plain)
  })

  it("uses a bounded TLS pool for IAM-authenticated RDS Proxy connections", async () => {
    const proxied = await createDb({
      databaseUrl: "postgresql://ignored:ignored@direct.example/db",
      sqlitePath: ":memory:",
      rdsProxy: {
        host: "proxy.example.rds.amazonaws.com",
        port: 5432,
        database: "launch_campaign",
        username: "campaign_app",
        region: "eu-west-2",
        applicationName: "launch-campaign-test",
      },
    })
    expect(proxied.kind).toBe("postgres")
    if (proxied.kind === "postgres") {
      expect(proxied.pool.options).toMatchObject({
        host: "proxy.example.rds.amazonaws.com",
        max: 2,
        connectionTimeoutMillis: 4_000,
        idleTimeoutMillis: 60_000,
        maxLifetimeSeconds: 82_800,
      })
      expect(proxied.pool.options.ssl).toEqual({ rejectUnauthorized: true })
      expect(typeof proxied.pool.options.password).toBe("function")
    }
    await closeDb(proxied)
  })
})
