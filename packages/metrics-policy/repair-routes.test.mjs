import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const cli = fileURLToPath(new URL("./repair-routes.mjs", import.meta.url))
const name = "/obsidion/staging/web-wallet/PROXY_ROUTES"
const predicate = {
  upstream: "https://api.predicate.io",
  paths: ["/v2/attestation"],
  headers: { "x-api-key": "PREDICATE_API_KEY" },
}
const usage = {
  upstream: "https://api.staging.zk.money/v1/usage",
  paths: ["/events", "/paylink-events", "/error-reports"],
  headers: { "x-metrics-key": "ZKMONEY_METRICS_KEY" },
}
const stale = JSON.stringify({ predicate, usage })
const meta = {
  Name: name,
  Type: "SecureString",
  KeyId: "alias/fictional-key",
  Tier: "Standard",
  DataType: "text",
  Description: "Route table",
}

// Stands in for the AWS CLI: answers from REPAIR_FIXTURE and reports each call's args on fd 3.
const preload = `
  import childProcess from "node:child_process"
  import { writeSync } from "node:fs"
  import { syncBuiltinESMExports } from "node:module"
  const fixture = JSON.parse(process.env.REPAIR_FIXTURE)
  childProcess.execFileSync = (command, args) => {
    writeSync(3, JSON.stringify([command, ...args]) + "\\n")
    switch (args[5]) {
      case "describe-parameters":
        return JSON.stringify({ Parameters: fixture.meta ? [fixture.meta] : [] })
      case "get-parameter":
        return JSON.stringify({ Parameter: { Value: fixture.value, Version: fixture.version } })
      case "put-parameter":
        return JSON.stringify({ Version: fixture.written ?? fixture.version + 1 })
    }
    throw new Error("unexpected call")
  }
  syncBuiltinESMExports()
`

function repair(fixture, ...argv) {
  // Without AWS configuration, a call that escapes the stub fails instead of reaching SSM.
  const env = {
    ...process.env,
    AWS_CONFIG_FILE: "/nonexistent",
    AWS_SHARED_CREDENTIALS_FILE: "/nonexistent",
    REPAIR_FIXTURE: JSON.stringify({ meta, version: 7, ...fixture }),
  }
  for (const name of [
    "METRICS_AWS_PROFILE_STAGING",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
  ])
    delete env[name]
  const result = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, ...argv],
    { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe", "pipe"] },
  )
  const calls = result.output[3]
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const put = calls.find((call) => call[6] === "put-parameter")
  const flag = (option) => put?.[put.indexOf(option) + 1]
  return { ...result, calls, put, flag }
}

test("a dry run reports the missing path and writes nothing", () => {
  const result = repair({ value: stale }, "staging")
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /version 7 is missing \/feedback/)
  assert.match(result.stdout, /Dry run/)
  assert.deepEqual(
    result.calls.map((call) => call[6]),
    ["describe-parameters", "get-parameter"],
  )
  assert.equal(result.calls[0][2], "zkmoney-staging")
})

test("--apply adds the path, keeps every route, and restates the parameter settings", () => {
  const result = repair({ value: stale }, "staging", "--apply")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.flag("--value")), {
    predicate,
    usage: { ...usage, paths: [...usage.paths, "/feedback"] },
  })
  assert.equal(result.flag("--name"), name)
  assert.ok(result.put.includes("--overwrite"))
  for (const [option, value] of [
    ["--type", "SecureString"],
    ["--key-id", "alias/fictional-key"],
    ["--tier", "Standard"],
    ["--data-type", "text"],
    ["--description", "Route table"],
  ])
    assert.equal(result.flag(option), value)
  assert.match(result.stdout, /version 8\. Version 7 is the rollback/)
  assert.doesNotMatch(result.stdout + result.stderr, /predicate\.io|ZKMONEY_METRICS_KEY/)

  const again = repair({ value: result.flag("--value"), version: 8 }, "staging", "--apply")
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /already has every wallet usage path/)
  assert.equal(again.put, undefined)
})

test("the repair fails on a concurrent write or a missing parameter", () => {
  const raced = repair({ value: stale, written: 9 }, "staging", "--apply")
  assert.equal(raced.status, 1)
  assert.match(raced.stderr, /changed during the repair: read version 7, wrote 9/)

  const missing = repair({ value: stale, meta: null }, "staging", "--apply")
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /does not exist/)
})

test("the repair only accepts a deployed tier and an explicit --apply", () => {
  for (const argv of [[], ["dev"], ["staging", "--force"], ["staging", "--apply", "extra"]]) {
    const result = repair({ value: stale }, ...argv)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Usage:/)
    assert.deepEqual(result.calls, [])
  }
})
