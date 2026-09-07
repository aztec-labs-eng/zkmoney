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
    paths: ["/events", "/paylink-events", "/error-reports"],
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

test("SSM production provisioning rejects stale staging keys even without a proxy", () => {
  for (const path of ["common/POSTHOG_API_KEY", "zkmoney-api/POSTHOG_STAGING_API_KEY"]) {
    const result = check("prod", {
      "zkmoney-api/METRICS_KEY": key,
      [path]: "fictional-staging-secret",
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Remove POSTHOG/)
    assert.doesNotMatch(result.stderr, /fictional-staging-secret/)
  }
})
