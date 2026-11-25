import { strict as assert } from "node:assert"
import { test } from "node:test"
import {
  posthogConfig,
  validateWalletConfig,
  validateCampaignConfig,
  validateSeparation,
} from "./config.mjs"

function fixture(tier) {
  const key = tier.repeat(32)
  return {
    api: {
      METRICS_KEY: key,
      DATABASE_URL: `postgres://user:secret@${tier}.internal/metrics`,
      ...(tier === "prod"
        ? {
            POSTHOG_PRODUCTION_API_KEY: "prod-key",
          }
        : { POSTHOG_STAGING_API_KEY: "existing-key" }),
    },
    proxy: {
      ZKMONEY_METRICS_KEY: key,
      PROXY_ROUTES: JSON.stringify({
        usage: {
          upstream: `https://api.${tier === "prod" ? "" : `${tier}.`}zk.money/v1/usage`,
          paths: [
            "/events",
            "/paylink-events",
            "/error-reports",
            "/feedback",
            "/bug-reports/status",
          ],
          headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
        },
      }),
    },
  }
}
function read(tier, f = fixture(tier)) {
  return validateWalletConfig(tier, f.api, f.proxy)
}

test("distinct database, proxy, and PostHog destinations pass", () => {
  assert.doesNotThrow(() => validateSeparation(read("staging"), read("prod")))
  assert.equal(read("dev").environment, "staging")
})

test("the provisioning gate defers database placeholders but the release check rejects them", () => {
  for (const value of [undefined, "", "REPLACE"]) {
    const f = fixture("staging")
    f.api.DATABASE_URL = value
    assert.equal(
      validateWalletConfig("staging", f.api, f.proxy, { allowMissingDatabase: true }).database,
      undefined,
    )
    assert.throws(() => read("staging", f), /DATABASE_URL/)
  }
})

test("cross-tier database credentials still identify the same database", () => {
  const f = fixture("prod")
  f.api.DATABASE_URL = "postgresql://other:different@staging.internal:5432/metrics"
  assert.throws(() => validateSeparation(read("staging"), read("prod", f)), /databases must differ/)
})

test("the proxy cannot silently send staging rows to production Postgres", () => {
  const f = fixture("staging")
  f.proxy.PROXY_ROUTES = fixture("prod").proxy.PROXY_ROUTES
  assert.throws(() => read("staging", f), /staging Postgres/)
  const g = fixture("staging")
  g.proxy.ZKMONEY_METRICS_KEY = "wrong-key"
  assert.throws(() => read("staging", g), /keys must match/)
})

test("a configured proxy without /feedback is rejected", () => {
  for (const tier of ["staging", "prod"]) {
    const f = fixture(tier)
    const routes = JSON.parse(f.proxy.PROXY_ROUTES)
    routes.usage.paths = routes.usage.paths.filter((path) => path !== "/feedback")
    f.proxy.PROXY_ROUTES = JSON.stringify(routes)
    assert.throws(() => read(tier, f), /Usage proxy is missing \/feedback/)
  }
})

test("a configured proxy without /bug-reports/status is rejected", () => {
  for (const tier of ["staging", "prod"]) {
    const f = fixture(tier)
    const routes = JSON.parse(f.proxy.PROXY_ROUTES)
    routes.usage.paths = routes.usage.paths.filter((path) => path !== "/bug-reports/status")
    f.proxy.PROXY_ROUTES = JSON.stringify(routes)
    assert.throws(() => read(tier, f), /Usage proxy is missing \/bug-reports\/status/)
  }
})

test("a proxy that exposes /bug-reports/fixed is rejected", () => {
  const f = fixture("staging")
  const routes = JSON.parse(f.proxy.PROXY_ROUTES)
  routes.usage.paths.push("/bug-reports/fixed")
  f.proxy.PROXY_ROUTES = JSON.stringify(routes)
  assert.throws(() => read("staging", f), /must not expose \/bug-reports\/fixed/)
})

test("the direct campaign facts path must agree with wallet forwarding", () => {
  const wallet = read("staging")
  const campaign = {
    DATABASE_URL: "postgres://user:secret@campaign.internal/app",
    POSTHOG_STAGING_API_KEY: "existing-key",
  }
  assert.doesNotThrow(() => validateCampaignConfig("dev", campaign, wallet))
  assert.throws(
    () =>
      validateCampaignConfig("staging", { ...campaign, POSTHOG_STAGING_API_KEY: "wrong" }, wallet),
    /same PostHog/,
  )
})

test("PostHog uses only the selected environment's key and rejects shared keys", () => {
  assert.equal(posthogConfig("production", { POSTHOG_STAGING_API_KEY: "staging" }).key, undefined)
  assert.equal(
    posthogConfig("staging", { POSTHOG_PRODUCTION_API_KEY: "production" }).key,
    undefined,
  )
  assert.equal(
    posthogConfig("production", { POSTHOG_PRODUCTION_API_KEY: "production" }).key,
    "production",
  )
  assert.throws(
    () =>
      posthogConfig("production", {
        POSTHOG_STAGING_API_KEY: "same",
        POSTHOG_PRODUCTION_API_KEY: "same",
      }),
    /keys must differ/,
  )
  const f = fixture("prod")
  f.api.POSTHOG_PRODUCTION_API_KEY = "existing-key"
  assert.throws(
    () => validateSeparation(read("staging"), read("prod", f)),
    /PostHog keys must differ/,
  )
})

test("error reports go to Sentry only on a US-region DSN", () => {
  const dsn = `https://${"0a".repeat(16)}@o1234.ingest.us.sentry.io/42`
  assert.equal(read("staging").sentry, false)
  const f = fixture("staging")
  f.api.SENTRY_DSN = dsn
  assert.equal(read("staging", f).sentry, true)
  assert.equal(validateWalletConfig("staging", f.api, {}, { allowMissingProxy: true }).sentry, true)
  for (const other of [
    dsn.replace(".us.", ".de."),
    dsn.replace("@", "@evil.example/"),
    "REPLACE",
  ]) {
    f.api.SENTRY_DSN = other
    assert.throws(() => read("staging", f), /US-region/)
  }
})

test("only provisioning can defer an absent optional proxy", () => {
  const f = fixture("staging")
  const options = { allowMissingProxy: true }
  assert.equal(validateWalletConfig("staging", f.api, {}, options).proxyConfigured, false)
  assert.throws(() => validateWalletConfig("staging", f.api, {}), /PROXY_ROUTES/)
  for (const PROXY_ROUTES of ["", "REPLACE", "{}", "invalid json"]) {
    assert.throws(() => validateWalletConfig("staging", f.api, { PROXY_ROUTES }, options))
  }
  assert.throws(
    () =>
      validateWalletConfig("staging", f.api, { ...f.proxy, ZKMONEY_METRICS_KEY: "wrong" }, options),
    /keys must match/,
  )
})

test("campaign audit checks the active RDS Proxy and rejects incomplete configuration", () => {
  const campaign = {
    DATABASE_URL: "postgres://user:secret@unused.internal/old",
    DATABASE_CONNECTION_MODE: "rds-proxy-iam",
    DATABASE_PROXY_HOST: "campaign.proxy.internal",
    DATABASE_PROXY_DATABASE: "campaign",
    DATABASE_PROXY_PORT: "5432",
  }
  const wallet = read("staging")
  assert.equal(
    validateCampaignConfig("staging", campaign, wallet).database,
    "campaign.proxy.internal:5432/campaign",
  )
  for (const change of [
    { DATABASE_PROXY_HOST: "" },
    { DATABASE_PROXY_DATABASE: "" },
    { DATABASE_PROXY_PORT: "0" },
    { DATABASE_PROXY_PORT: "65536" },
    { DATABASE_CONNECTION_MODE: "unknown" },
  ]) {
    assert.throws(() => validateCampaignConfig("staging", { ...campaign, ...change }, wallet))
  }
})
