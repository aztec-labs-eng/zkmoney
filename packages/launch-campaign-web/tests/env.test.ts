import { describe, expect, it } from "vitest"
import { loadServerEnv } from "../server/env"

const valid = {
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
  X_CLIENT_ID: "id",
  X_CLIENT_SECRET: "secret",
}

describe("loadServerEnv", () => {
  it("accepts a complete local env and defaults baseURL + sqlite", () => {
    const env = loadServerEnv({ ...valid })
    expect(env.deployed).toBe(false)
    expect(env.baseURL).toBe("http://localhost:3000")
    expect(env.db.databaseUrl).toBeUndefined()
    expect(env.db.sqlitePath).toBe(".data/launch-campaign.sqlite")
  })

  it("lists every missing variable at once", () => {
    expect(() => loadServerEnv({})).toThrowError(
      /BETTER_AUTH_SECRET.*\n.*X_CLIENT_ID.*\n.*X_CLIENT_SECRET/s,
    )
  })

  it("rejects a short secret", () => {
    expect(() => loadServerEnv({ ...valid, BETTER_AUTH_SECRET: "short" })).toThrowError(
      /at least 32 characters/,
    )
  })

  it("requires DATABASE_URL and an https BETTER_AUTH_URL on Vercel", () => {
    expect(() =>
      loadServerEnv({ ...valid, VERCEL: "1", BETTER_AUTH_URL: "http://campaign.zk.money" }),
    ).toThrowError(/DATABASE_URL.*required|https/s)
    const env = loadServerEnv({
      ...valid,
      VERCEL: "1",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
    })
    expect(env.deployed).toBe(true)
    expect(env.db.databaseUrl).toBe("postgresql://user:pass@host/db")
  })
})
