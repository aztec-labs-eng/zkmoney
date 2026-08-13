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
    expect(env.inviteBaseUrl).toBe("http://localhost:3000/invite")
    expect(env.inviteCookieDomain).toBeUndefined()
    expect(env.og.bucket).toBeUndefined()
    // No bucket outside deployed environments: OG cards fall back to the local disk store.
    expect(env.og.localDir).toBe(".data/og-images")
  })

  it("takes the dedicated invite domain and cookie domain from env", () => {
    const env = loadServerEnv({
      ...valid,
      INVITE_LINK_BASE_URL: "https://invite.zk.money/",
      INVITE_COOKIE_DOMAIN: ".zk.money",
    })
    expect(env.inviteBaseUrl).toBe("https://invite.zk.money")
    expect(env.inviteCookieDomain).toBe(".zk.money")
  })

  it("requires the S3 region once the OG bucket is set", () => {
    expect(() => loadServerEnv({ ...valid, OG_IMAGE_BUCKET: "bucket" })).toThrowError(
      /OG_IMAGE_S3_REGION/,
    )
    const env = loadServerEnv({
      ...valid,
      OG_IMAGE_BUCKET: "bucket",
      OG_IMAGE_S3_REGION: "eu-west-2",
      XAI_API_KEY: "xai-key",
    })
    expect(env.og).toMatchObject({
      bucket: "bucket",
      region: "eu-west-2",
      xaiApiKey: "xai-key",
      xaiModel: "grok-imagine-image-2.0",
    })
    // A configured bucket wins over the disk store, and deployed envs never get one.
    expect(env.og.localDir).toBeUndefined()
    const deployed = loadServerEnv({
      ...valid,
      VERCEL: "1",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
    })
    expect(deployed.og.localDir).toBeUndefined()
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
