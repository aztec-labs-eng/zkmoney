import { describe, expect, it } from "vitest"
import { loadDbEnv, loadServerEnv } from "../src/api/env"

const valid = {
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
}

describe("loadServerEnv", () => {
  it("loads and validates IAM-authenticated RDS Proxy settings", () => {
    const db = loadDbEnv({
      DATABASE_CONNECTION_MODE: "rds-proxy-iam",
      DATABASE_PROXY_HOST: "proxy.example.rds.amazonaws.com",
      DATABASE_PROXY_DATABASE: "launch_campaign",
      DATABASE_PROXY_USER: "campaign_app",
      DATABASE_PROXY_AWS_REGION: "eu-west-2",
    })
    expect(db.rdsProxy).toMatchObject({
      host: "proxy.example.rds.amazonaws.com",
      port: 5432,
      database: "launch_campaign",
      username: "campaign_app",
      region: "eu-west-2",
    })
    expect(() => loadDbEnv({ DATABASE_CONNECTION_MODE: "rds-proxy-iam" })).toThrowError(
      /DATABASE_PROXY_HOST/,
    )
    expect(() => loadDbEnv({ DATABASE_CONNECTION_MODE: "unknown" })).toThrowError(
      /DATABASE_CONNECTION_MODE/,
    )
  })

  it("accepts a complete local env and defaults baseURL + sqlite", () => {
    const env = loadServerEnv({ ...valid })
    expect(env.deployed).toBe(false)
    expect(env.baseURL).toBe("http://localhost:3000")
    expect(env.db.databaseUrl).toBeUndefined()
    expect(env.db.sqlitePath).toBe(".data/launch-campaign.sqlite")
    expect(env.accountServiceUrl).toBe("http://localhost:8060")
    expect(env.inviteBaseUrl).toBe("http://localhost:3000/launch/invite")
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

  it("validates the push env pairs", () => {
    expect(() => loadServerEnv({ ...valid, VAPID_PUBLIC_KEY: "pub" })).toThrowError(
      /VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together/,
    )
    expect(() =>
      loadServerEnv({ ...valid, PUSH_SQS_QUEUE_URL: "https://sqs.example/q" }),
    ).toThrowError(/PUSH_SQS_REGION/)
    const env = loadServerEnv({
      ...valid,
      VAPID_PUBLIC_KEY: "pub",
      VAPID_PRIVATE_KEY: "priv",
      PUSH_SQS_QUEUE_URL: "https://sqs.example/q",
      PUSH_SQS_REGION: "eu-west-2",
    })
    expect(env.push).toMatchObject({
      vapidPublicKey: "pub",
      vapidPrivateKey: "priv",
      vapidSubject: "mailto:hello@zk.money",
      sqsQueueUrl: "https://sqs.example/q",
      sqsRegion: "eu-west-2",
    })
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
      AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
      CAMPAIGN_ORIGIN_SECRET: "edge-secret",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
      ACCOUNT_SERVICE_URL: "https://account.zk.money",
    })
    expect(deployed.og.localDir).toBeUndefined()
  })

  it("lists every missing variable at once", () => {
    expect(() => loadServerEnv({})).toThrowError(/BETTER_AUTH_SECRET/)
  })

  // The campaign's path is added by the app; a path here would become Better Auth's base path.
  it("takes BETTER_AUTH_URL as an origin, never a URL with a path", () => {
    expect(loadServerEnv({ ...valid, BETTER_AUTH_URL: "http://localhost:3000/" }).baseURL).toBe(
      "http://localhost:3000",
    )
    expect(() =>
      loadServerEnv({ ...valid, BETTER_AUTH_URL: "https://wallet.staging.zk.money/launch" }),
    ).toThrowError(/origin with no path/)
  })

  it("requires ACCOUNT_SERVICE_URL in deployed environments (no localhost fallback)", () => {
    expect(() =>
      loadServerEnv({
        ...valid,
        AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
        CAMPAIGN_ORIGIN_SECRET: "edge-secret",
        BETTER_AUTH_URL: "https://campaign.zk.money",
        DATABASE_URL: "postgresql://user:pass@host/db",
      }),
    ).toThrowError(/ACCOUNT_SERVICE_URL is required/)
    const env = loadServerEnv({
      ...valid,
      AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
      CAMPAIGN_ORIGIN_SECRET: "edge-secret",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
      ACCOUNT_SERVICE_URL: "https://account.staging.zk.money",
    })
    expect(env.accountServiceUrl).toBe("https://account.staging.zk.money")
  })

  // Without the stamp the API believes any forwarded address, and the per-IP limits are then keyed
  // on a header the caller picks. The AWS origin is publicly resolvable, so nothing else stops a
  // request that skipped the edge.
  it("requires CAMPAIGN_ORIGIN_SECRET in deployed environments", () => {
    const deployed = {
      ...valid,
      AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
      ACCOUNT_SERVICE_URL: "https://account.zk.money",
    }
    expect(() => loadServerEnv(deployed)).toThrowError(/CAMPAIGN_ORIGIN_SECRET is required/)
    expect(loadServerEnv({ ...deployed, CAMPAIGN_ORIGIN_SECRET: "edge-secret" }).originSecret).toBe(
      "edge-secret",
    )
    // Local dev has no edge to stamp anything, so it stays optional there.
    expect(loadServerEnv(valid).originSecret).toBe("")
  })

  it("rejects a short secret", () => {
    expect(() => loadServerEnv({ ...valid, BETTER_AUTH_SECRET: "short" })).toThrowError(
      /at least 32 characters/,
    )
  })

  it("requires database configuration and an https URL in deployed environments", () => {
    expect(() =>
      loadServerEnv({
        ...valid,
        AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
        CAMPAIGN_ORIGIN_SECRET: "edge-secret",
        BETTER_AUTH_URL: "http://campaign.zk.money",
        ACCOUNT_SERVICE_URL: "https://account.zk.money",
      }),
    ).toThrowError(/DATABASE_URL.*required|https/s)
    const env = loadServerEnv({
      ...valid,
      AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
      CAMPAIGN_ORIGIN_SECRET: "edge-secret",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      DATABASE_URL: "postgresql://user:pass@host/db",
      ACCOUNT_SERVICE_URL: "https://account.zk.money",
    })
    expect(env.deployed).toBe(true)
    expect(env.db.databaseUrl).toBe("postgresql://user:pass@host/db")

    const proxyEnv = loadServerEnv({
      ...valid,
      AWS_LAMBDA_FUNCTION_NAME: "launch-campaign-api-test",
      CAMPAIGN_ORIGIN_SECRET: "edge-secret",
      BETTER_AUTH_URL: "https://campaign.zk.money",
      ACCOUNT_SERVICE_URL: "https://account.zk.money",
      DATABASE_CONNECTION_MODE: "rds-proxy-iam",
      DATABASE_PROXY_HOST: "proxy.example.rds.amazonaws.com",
      DATABASE_PROXY_DATABASE: "launch_campaign",
      DATABASE_PROXY_USER: "campaign_app",
      DATABASE_PROXY_AWS_REGION: "eu-west-2",
    })
    expect(proxyEnv.db.rdsProxy?.host).toBe("proxy.example.rds.amazonaws.com")
  })
})
