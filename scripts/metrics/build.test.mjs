import { strict as assert } from "node:assert"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { checkMetricsArtifact, metricsBuildTarget } from "./build.mjs"

test("production build mode alone never selects production metrics", () => {
  assert.equal(
    metricsBuildTarget({ MODE: "production", PROD: true }, "campaign").environment,
    "staging",
  )
  assert.equal(metricsBuildTarget({}, "wallet").analyticsUrl, "")
  assert.equal(
    metricsBuildTarget({}, "campaign").analyticsUrl,
    "https://wallet.staging.zk.money/svc/usage",
  )
})

test("the explicit deployment target controls hosted and desktop destinations", () => {
  assert.equal(
    metricsBuildTarget(
      { VITE_METRICS_ENVIRONMENT: "production", VITE_ZKMONEY_API_URL: "/svc/usage" },
      "wallet",
    ).environment,
    "production",
  )
  assert.equal(
    metricsBuildTarget(
      { VITE_METRICS_ENVIRONMENT: "production", VITE_CAMPAIGN_ENV: "prod" },
      "campaign",
    ).analyticsUrl,
    "https://wallet.zk.money/svc/usage",
  )
  assert.doesNotThrow(() =>
    metricsBuildTarget({ VITE_ZKMONEY_API_URL: "http://localhost:5173/svc/usage" }, "wallet"),
  )
})

test("campaign pings cannot target a nonexistent same-origin proxy", () => {
  assert.throws(
    () => metricsBuildTarget({ VITE_ZKMONEY_API_URL: "/svc/usage" }, "campaign"),
    /absolute/,
  )
})

test("non-production builds cannot use a production proxy or disguised override", () => {
  for (const url of [
    "https://wallet.zk.money/svc/usage",
    "//wallet.zk.money/svc/usage",
    "https://wallet.staging.zk.money.evil/svc/usage",
    "https://wallet.staging.zk.money/svc/usage?tag=private",
    "https://user:password@wallet.staging.zk.money/svc/usage",
  ]) {
    assert.throws(() => metricsBuildTarget({ VITE_ZKMONEY_API_URL: url }, "wallet"))
  }
  assert.throws(() =>
    metricsBuildTarget(
      {
        VITE_METRICS_ENVIRONMENT: "production",
        VITE_ZKMONEY_API_URL: "https://wallet.staging.zk.money/svc/usage",
      },
      "wallet",
    ),
  )
  assert.throws(() => metricsBuildTarget({ VITE_METRICS_ENVIRONMENT: "prod" }, "wallet"))
  assert.throws(() =>
    metricsBuildTarget({ VITE_METRICS_ENVIRONMENT: "production" }, "wallet", "serve"),
  )
})

test("a cached production artifact cannot be deployed as a preview", () => {
  const dir = mkdtempSync(join(tmpdir(), "metrics-build-"))
  const file = join(dir, "metrics-target.json")
  try {
    writeFileSync(
      file,
      JSON.stringify(
        metricsBuildTarget(
          { VITE_METRICS_ENVIRONMENT: "production", VITE_ZKMONEY_API_URL: "/svc/usage" },
          "wallet",
        ),
      ),
    )
    assert.equal(checkMetricsArtifact(file, "prod"), "production")
    assert.throws(() => checkMetricsArtifact(file, "preview"))
    assert.throws(() => checkMetricsArtifact(file, "prodd"))
    writeFileSync(file, JSON.stringify(metricsBuildTarget({}, "campaign")))
    assert.equal(checkMetricsArtifact(file, "preview"), "staging")
    assert.throws(() => checkMetricsArtifact(file, "production"))
    writeFileSync(
      file,
      JSON.stringify(
        metricsBuildTarget({ VITE_ZKMONEY_API_URL: "http://localhost:5173/svc/usage" }, "wallet"),
      ),
    )
    assert.throws(() => checkMetricsArtifact(file, "staging"), /hosted wallet proxy/)
  } finally {
    rmSync(dir, { recursive: true })
  }
})
