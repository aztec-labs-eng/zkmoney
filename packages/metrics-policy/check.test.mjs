import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const cli = fileURLToPath(new URL("./check.mjs", import.meta.url))
const key = "fictional-ingest-key-".repeat(3)
function check(tier, values) {
  const parameters = Object.entries(values).map(([path, Value]) => ({
    Name: `/obsidion/${tier}/${path}`,
    Value,
  }))
  return spawnSync(process.execPath, [cli, "--ssm-stdin", tier], {
    input: JSON.stringify(parameters),
    encoding: "utf8",
  })
}
const routes = JSON.stringify({
  usage: {
    upstream: "https://api.staging.zk.money/v1/usage",
    paths: ["/events", "/paylink-events", "/error-reports", "/feedback", "/bug-reports/status"],
    headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
  },
})

test("SSM provisioning defers missing optional proxy and database configuration", () => {
  const result = check("staging", { "zkmoney-api/METRICS_KEY": key })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /proxy deferred/)
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(key))
})

test("SSM service values override common values while configured proxies remain strict", () => {
  const values = {
    "common/METRICS_KEY": "wrong-common-key",
    "zkmoney-api/METRICS_KEY": key,
    "web-wallet/ZKMONEY_METRICS_KEY": key,
    "web-wallet/PROXY_ROUTES": routes,
  }
  const valid = check("staging", values)
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /proxy checked/)
  const invalid = check("staging", {
    ...values,
    "web-wallet/ZKMONEY_METRICS_KEY": "wrong-proxy-key",
  })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /keys must match/)
  assert.doesNotMatch(valid.stdout + invalid.stderr, new RegExp(key))
})

test("SSM production provisioning accepts its environment key without a release date", () => {
  const result = check("prod", {
    "zkmoney-api/METRICS_KEY": key,
    "zkmoney-api/POSTHOG_PRODUCTION_API_KEY": "fictional-production-secret",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /fictional-production-secret/)
})

test("the deploy gate stops a Sentry DSN outside the US region and never prints one", () => {
  const dsn = `https://${"0a".repeat(16)}@o1234.ingest.us.sentry.io/42`
  const values = { "zkmoney-api/METRICS_KEY": key }
  assert.match(check("staging", values).stdout, /error reports to Postgres/)
  const valid = check("staging", { ...values, "zkmoney-api/SENTRY_DSN": dsn })
  assert.equal(valid.status, 0, valid.stderr)
  assert.match(valid.stdout, /error reports to Sentry/)
  const invalid = check("staging", {
    ...values,
    "zkmoney-api/SENTRY_DSN": dsn.replace(".us.", ".de."),
  })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /US-region/)
  assert.doesNotMatch(valid.stdout + invalid.stdout + invalid.stderr, /0a0a|o1234/)
})

for (const campaignRegion of [undefined, "us-west-2"]) {
  test(`cross-account audit reads worker SSM and active proxy destinations (${
    campaignRegion || "defaults"
  })`, () => {
    const preload = `
      import childProcess from "node:child_process"
      import { syncBuiltinESMExports } from "node:module"
      import { strict as assert } from "node:assert"
      childProcess.execFileSync = (command, args) => {
        assert.equal(command, "aws")
        const tier = args[args.indexOf("--profile") + 1].replace("zkmoney-", "")
        const wallet = args.includes("get-parameters-by-path")
        const factsSsm = args.includes("get-parameters")
        const expectedRegion = wallet || factsSsm ? "eu-west-2" :
          process.env.METRICS_CAMPAIGN_AWS_REGION || (tier === "dev" ? "eu-west-2" : "us-east-1")
        assert.equal(args[args.indexOf("--region") + 1], expectedRegion)
        const selected = tier === "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
        const captureKey = tier === "prod" ? "production-capture-key" : "staging-capture-key"
        const host = "https://eu.i.posthog.com"
        if (wallet) {
          const key = tier.repeat(32)
          const values = {
            "zkmoney-api/DATABASE_URL": "postgres://user:secret@" + tier + ".internal/metrics",
            "zkmoney-api/METRICS_KEY": key,
            ["zkmoney-api/" + selected + "_API_KEY"]: captureKey,
            ["zkmoney-api/" + selected + "_PROJECT_ID"]: tier + "-project",
            ["zkmoney-api/" + selected + "_HOST"]: host,
            ...(tier === "staging" ? {
              "zkmoney-api/SENTRY_DSN": "https://" + "0a".repeat(16) + "@o1234.ingest.us.sentry.io/42",
            } : {}),
            "web-wallet/ZKMONEY_METRICS_KEY": key,
            "web-wallet/PROXY_ROUTES": JSON.stringify({usage: {
              upstream: "https://api." + (tier === "prod" ? "" : "staging.") + "zk.money/v1/usage",
              paths: ["/events", "/paylink-events", "/error-reports", "/feedback", "/bug-reports/status"],
              headers: {"x-metrics-key": "ZKMONEY_METRICS_KEY"},
            }}),
          }
          return JSON.stringify({Parameters: Object.entries(values).map(([path, Value]) =>
            ({Name: "/obsidion/" + tier + "/" + path, Value}))})
        }
        if (factsSsm) {
          assert.notEqual(tier, "dev")
          const prefix = "/obsidion/" + tier + "/zkmoney-api/"
          assert.deepEqual(args.slice(args.indexOf("--names") + 1, args.indexOf("--with-decryption")), [
            prefix + selected + "_API_KEY", prefix + selected + "_PROJECT_ID",
            prefix + selected + "_HOST", prefix + "POSTHOG_HOST",
          ])
          const values = {
            ...(process.env.CHECK_FACTS_MISSING_KEY && tier === "prod" ? {} : {
              [selected + "_API_KEY"]: process.env.CHECK_FACTS_BAD_KEY && tier === "staging" ? "wrong-key" : captureKey,
            }),
            [selected + "_PROJECT_ID"]: tier + "-project",
            [selected + "_HOST"]: host,
          }
          return JSON.stringify({Parameters: Object.entries(values).map(([name, Value]) =>
            ({Name: prefix + name, Value}))})
        }
        if (args.includes("secretsmanager")) {
          const hostedDirect = process.env.CHECK_FACTS_DIRECT && tier === "staging"
          const prodPreProvision = process.env.CHECK_PROD_PREPROVISION && tier === "prod"
          assert.ok(tier === "dev" || hostedDirect || prodPreProvision)
          assert.equal(args[args.indexOf("--secret-id") + 1], hostedDirect ?
            "arn:aws:secretsmanager:us-east-1:123456789012:secret:staging-campaign" :
            "launch-campaign-api-" + tier)
          return JSON.stringify({SecretString: JSON.stringify({
            DATABASE_URL: "postgres://user:secret@" + (hostedDirect ? "staging-direct" : "unused") + ".internal/campaign",
            POSTHOG_STAGING_API_KEY: hostedDirect ? "wrong-secret-key" : "staging-capture-key",
            POSTHOG_PRODUCTION_API_KEY: "wrong-secret-key",
            POSTHOG_STAGING_HOST: host,
          })})
        }
        assert.ok(args.includes("get-function-configuration"))
        assert.equal(args[args.indexOf("--function-name") + 1],
          "launch-campaign-" + (tier === "dev" || process.env.CHECK_PROD_PREPROVISION && tier === "prod" ? "api" : "facts") + "-" + tier)
        return JSON.stringify({Environment: {Variables: {
          ...(tier === "dev" || process.env.CHECK_PROD_PREPROVISION && tier === "prod" ? {} : {CAMPAIGN_ENV: tier, FACTS_SSM_REGION: "eu-west-2"}),
          DATABASE_CONNECTION_MODE: process.env.CHECK_FACTS_DIRECT && tier === "staging" ? "direct" : "rds-proxy-iam",
          ...(process.env.CHECK_FACTS_DIRECT && tier === "staging" ? {
            CAMPAIGN_SECRETS_ARN: "arn:aws:secretsmanager:us-east-1:123456789012:secret:staging-campaign",
          } : {}),
          DATABASE_PROXY_HOST: tier + ".proxy.internal",
          DATABASE_PROXY_DATABASE: "campaign",
        }}})
      }
      syncBuiltinESMExports()
    `
    const env = { ...process.env, AWS_REGION: "eu-west-2" }
    delete env.METRICS_CAMPAIGN_AWS_REGION
    for (const tier of ["DEV", "STAGING", "PROD"]) delete env[`METRICS_AWS_PROFILE_${tier}`]
    if (campaignRegion) env.METRICS_CAMPAIGN_AWS_REGION = campaignRegion
    const result = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "--require-forwarding"],
      {
        encoding: "utf8",
        env,
      },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Campaign destinations checked/)
    assert.match(result.stdout, /staging: .* error reports to Sentry/)
    assert.match(result.stdout, /production: .* error reports to Postgres/)
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /unused.internal|proxy.internal|user:secret|0a0a|o1234/,
    )
    const mismatch = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "--require-forwarding"],
      { encoding: "utf8", env: { ...env, CHECK_FACTS_BAD_KEY: "1" } },
    )
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.stderr, /same PostHog project and host/)
    assert.doesNotMatch(mismatch.stderr, /wrong-key/)
    const direct = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "--require-forwarding"],
      { encoding: "utf8", env: { ...env, CHECK_FACTS_DIRECT: "1" } },
    )
    assert.equal(direct.status, 0, direct.stderr)
    assert.doesNotMatch(direct.stdout + direct.stderr, /wrong-secret-key|user:secret/)
    const preProvision = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "--require-forwarding", "--pre-provision-prod-facts"],
      { encoding: "utf8", env: { ...env, CHECK_PROD_PREPROVISION: "1" } },
    )
    assert.equal(preProvision.status, 0, preProvision.stderr)
    assert.match(preProvision.stdout, /production worker not yet provisioned/)
    assert.doesNotMatch(preProvision.stdout + preProvision.stderr, /wrong-secret-key|user:secret/)
    const missingCapture = spawnSync(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, "--require-forwarding", "--pre-provision-prod-facts"],
      { encoding: "utf8", env: { ...env, CHECK_PROD_PREPROVISION: "1", CHECK_FACTS_MISSING_KEY: "1" } },
    )
    assert.equal(missingCapture.status, 1)
    assert.match(missingCapture.stderr, /Both PostHog destinations must be enabled/)
  })
}
