import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { metricsBuildTarget } from "./build.mjs"

const cli = fileURLToPath(new URL("./desktop.mjs", import.meta.url))

test("desktop packaging validates the artifact before replacing sandbox proxies", () => {
  const dir = mkdtempSync(join(tmpdir(), "metrics-desktop-"))
  const configFile = join(dir, "config.json")
  const metricsFile = join(dir, "metrics-target.json")
  const original = JSON.stringify({
    hostname: "localhost",
    localPort: 5173,
    proxies: { "/svc/enclave": "http://localhost:5071" },
    startPath: "/",
  })
  const run = (slot, hostname) =>
    spawnSync(process.execPath, [cli, configFile, metricsFile, slot, hostname], {
      encoding: "utf8",
    })
  try {
    for (const [environment, slot, hostname] of [
      ["staging", "staging", "wallet.staging.zk.money"],
      ["production", "prod", "wallet.zk.money"],
      ["staging", "staging", "staging.zk.money"],
      ["production", "prod", "zk.money"],
    ]) {
      writeFileSync(configFile, original)
      writeFileSync(
        metricsFile,
        JSON.stringify(
          metricsBuildTarget(
            { VITE_METRICS_ENVIRONMENT: environment, VITE_ZKMONEY_API_URL: "/svc/usage" },
            "wallet",
          ),
        ),
      )
      const result = run(slot, hostname)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(readFileSync(configFile, "utf8")), {
        hostname,
        localPort: 0,
        startPath: "/",
        proxies: {
          "/svc/usage": `https://${
            environment === "production" ? "wallet.zk.money" : "wallet.staging.zk.money"
          }/svc/usage`,
        },
      })
      for (const invalidHost of environment === "production"
        ? [
            "wallet.staging.zk.money",
            "staging.zk.money",
            "zkmoney-web-wallet.vercel.app",
            "wallet.zk.money.evil",
            "",
          ]
        : ["wallet.zk.money", "zk.money", "localhost"]) {
        writeFileSync(configFile, original)
        const mismatch = run(slot, invalidHost)
        assert.equal(mismatch.status, 1)
        assert.match(mismatch.stderr, /require a passkey hostname/)
        assert.equal(readFileSync(configFile, "utf8"), original)
      }
    }
    // The final artifact above targets production; preview packaging must fail before writing.
    writeFileSync(configFile, original)
    assert.equal(run("staging", "wallet.staging.zk.money").status, 1)
    assert.equal(readFileSync(configFile, "utf8"), original)
    for (const target of [
      metricsBuildTarget({}, "campaign"),
      metricsBuildTarget(
        { VITE_ZKMONEY_API_URL: "https://wallet.staging.zk.money/svc/usage" },
        "wallet",
      ),
    ]) {
      writeFileSync(metricsFile, JSON.stringify(target))
      assert.equal(run("staging", "wallet.staging.zk.money").status, 1)
      assert.equal(readFileSync(configFile, "utf8"), original)
    }
    rmSync(metricsFile)
    const missing = run("staging", "wallet.staging.zk.money")
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /rebuild/)
    assert.equal(readFileSync(configFile, "utf8"), original)
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test("desktop channels choose one target for metrics, GitHub settings, and release metadata", () => {
  for (const [event, refType, refName, environment, slot, prerelease] of [
    ["push", "tag", "desktop-v1.2.3", "production", "prod", false],
    ["push", "tag", "desktop-v1.2.3-rc1", "staging", "staging", true],
    ["workflow_dispatch", "branch", "next", "staging", "staging", true],
    ["workflow_dispatch", "tag", "desktop-v1.2.3", "staging", "staging", true],
  ]) {
    const result = spawnSync(process.execPath, [cli, "--release-target", event, refType, refName], {
      encoding: "utf8",
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      result.stdout,
      `environment=${environment}\nslot=${slot}\nprerelease=${prerelease}\n`,
    )
  }
  for (const [event, refType, refName] of [
    ["push", "branch", "next"],
    ["push", "tag", "v1.2.3"],
    ["pull_request", "branch", "next"],
  ]) {
    const result = spawnSync(process.execPath, [cli, "--release-target", event, refType, refName], {
      encoding: "utf8",
    })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
  }
})
