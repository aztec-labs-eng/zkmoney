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
    paths: ["/events", "/paylink-events", "/error-reports", "/feedback"],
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

test("the SSM gate rejects a configured proxy without /feedback", () => {
  const stale = JSON.parse(routes)
  stale.usage.paths = stale.usage.paths.filter((path) => path !== "/feedback")
  const result = check("staging", {
    "zkmoney-api/METRICS_KEY": key,
    "web-wallet/ZKMONEY_METRICS_KEY": key,
    "web-wallet/PROXY_ROUTES": JSON.stringify(stale),
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Usage proxy is missing \/feedback/)
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(key))
})

test("SSM production provisioning accepts its environment key without a release date", () => {
  const result = check("prod", {
    "zkmoney-api/METRICS_KEY": key,
    "zkmoney-api/POSTHOG_PRODUCTION_API_KEY": "fictional-production-secret",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stdout + result.stderr, /fictional-production-secret/)
})

for (const campaignRegion of [undefined, "us-west-2"]) {
  test(`cross-account audit reads campaign regions and active proxy destinations (${
    campaignRegion || "defaults"
  })`, () => {
    const preload = `
      import childProcess from "node:child_process"
      import { syncBuiltinESMExports } from "node:module"
      import { strict as assert } from "node:assert"
      childProcess.execFileSync = (command, args) => {
        assert.equal(command, "aws")
        const tier = args[args.indexOf("--profile") + 1].replace("zkmoney-", "")
        const wallet = args.includes("ssm")
        const expectedRegion = wallet ? "eu-west-2" :
          process.env.METRICS_CAMPAIGN_AWS_REGION || (tier === "dev" ? "eu-west-2" : "us-east-1")
        assert.equal(args[args.indexOf("--region") + 1], expectedRegion)
        if (wallet) {
          const key = tier.repeat(32)
          const values = {
            "zkmoney-api/DATABASE_URL": "postgres://user:secret@" + tier + ".internal/metrics",
            "zkmoney-api/METRICS_KEY": key,
            "web-wallet/ZKMONEY_METRICS_KEY": key,
            "web-wallet/PROXY_ROUTES": JSON.stringify({usage: {
              upstream: "https://api." + (tier === "prod" ? "" : "staging.") + "zk.money/v1/usage",
              paths: ["/events", "/paylink-events", "/error-reports", "/feedback"],
              headers: {"x-metrics-key": "ZKMONEY_METRICS_KEY"},
            }}),
          }
          return JSON.stringify({Parameters: Object.entries(values).map(([path, Value]) =>
            ({Name: "/obsidion/" + tier + "/" + path, Value}))})
        }
        if (args.includes("secretsmanager")) return JSON.stringify({SecretString: JSON.stringify({
          DATABASE_URL: "postgres://user:secret@unused.internal/campaign",
          DATABASE_CONNECTION_MODE: "direct",
        })})
        assert.ok(args.includes("get-function-configuration"))
        return JSON.stringify({Environment: {Variables: {
          DATABASE_CONNECTION_MODE: "rds-proxy-iam",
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
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli],
      {
        encoding: "utf8",
        env,
      },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Campaign destinations checked/)
    assert.doesNotMatch(result.stdout + result.stderr, /unused.internal|proxy.internal|user:secret/)
  })
}
