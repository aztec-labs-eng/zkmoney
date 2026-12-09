import assert from "node:assert/strict"
import { test } from "node:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

test("database bootstrap provisions separate sibling credentials and the reporting role", () => {
  const root = mkdtempSync(join(tmpdir(), "plyg-database-"))
  try {
    mkdirSync(join(root, "bin"))
    const executable = (name: string, source: string) => {
      writeFileSync(join(root, "bin", name), `#!${process.execPath}\n${source}`)
      chmodSync(join(root, "bin", name), 0o755)
    }
    executable(
      "aws",
      `
const fs = require("node:fs"), args = process.argv.slice(2)
if (args[0] === "secretsmanager") console.log(JSON.stringify({username: "testadmin", password: "test-password"}))
else if (args[0] === "ssm" && args[1] === "get-parameter") {
  const name = args[args.indexOf('--name') + 1]
  const saved = fs.existsSync(process.env.CAPTURE) ? fs.readFileSync(process.env.CAPTURE, 'utf8').trim().split('\\n').map(JSON.parse).find(item => item.name === name) : undefined
  if (saved) console.log(saved.value)
  else { console.error('An error occurred (ParameterNotFound)'); process.exit(254) }
} else if (args[0] === "ssm" && args[1] === "put-parameter") {
  const option = name => args[args.indexOf(name) + 1]
  fs.appendFileSync(process.env.CAPTURE, JSON.stringify({name: option("--name"), value: option("--value")}) + "\\n")
} else process.exit(99)
`,
    )
    executable(
      "psql",
      `require("node:fs").appendFileSync(process.env.SQL_CAPTURE, process.argv.slice(2).join(" ") + "\\n")`,
    )
    const env = {
      ...process.env,
      PATH: `${root}/bin:${process.env.PATH}`,
      TIER: "playground",
      AWS_REGION: "eu-west-2",
      RDS_ENDPOINT: "plyg.example.invalid",
      RDS_MASTER_SECRET_ARN: "test-secret",
      CAPTURE: join(root, "ssm"),
      SQL_CAPTURE: join(root, "sql"),
      DEPLOY_TARGETS_DIR: join(root, "targets"),
    }
    const script = resolve(import.meta.dirname, "../../../../iac/scripts/rds-bootstrap.sh")
    for (const deployment of ["abcdefgh", "migr-b"]) {
      const result = spawnSync("bash", [script], {
        env: { ...env, TARGET_DEPLOYMENT: deployment },
        encoding: "utf8",
      })
      assert.equal(result.status, 0, result.stderr)
    }
    assert.equal(readFileSync(join(root, "ssm"), "utf8").trim().split("\n").length, 2)
    assert.doesNotMatch(readFileSync(join(root, "sql"), "utf8"), /zkmoney_api|zkmoney_reporting/)
    const staging = spawnSync("bash", [script], {
      env: { ...env, TIER: "staging", TARGET_DEPLOYMENT: "", PLAYGROUND_RESOLVER_DATABASE: "true" },
      encoding: "utf8",
    })
    assert.equal(staging.status, 0, staging.stderr)
    const credentials = readFileSync(join(root, "ssm"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.equal(credentials.length, 4)
    assert.equal(new Set(credentials.map(({ name }) => name)).size, 4)
    const urls = credentials.map(({ value }) => new URL(value))
    assert.equal(new Set(urls.map(({ pathname }) => pathname)).size, 4)
    assert.equal(new Set(urls.map(({ username }) => username)).size, 4)
    const sql = readFileSync(join(root, "sql"), "utf8")
    for (const url of urls) {
      const database = url.pathname.slice(1)
      assert.ok(sql.includes(`CREATE DATABASE "${database}"`))
      assert.ok(sql.includes(`GRANT CONNECT ON DATABASE "${database}" TO "${url.username}"`))
      if (database.startsWith("plyg_")) {
        assert.ok(sql.includes(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`))
      }
    }
    assert.match(sql, /CREATE ROLE "zkmoney_reporting" NOLOGIN/)

    for (const deployment of ["abcdefgh", "migr-b", "migr-b"]) {
      const result = spawnSync("bash", [script], {
        env: { ...env, TARGET_DEPLOYMENT: deployment, PLAYGROUND_RESOLVER_DATABASE: "true" },
        encoding: "utf8",
      })
      assert.equal(result.status, 0, result.stderr)
    }
    const withResolver = readFileSync(join(root, "ssm"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.deepEqual(withResolver.slice(0, 4), credentials)
    const resolverDbs = withResolver.slice(4).map(({ name, value }) => [name, new URL(value)] as const)
    assert.deepEqual(resolverDbs.map(([name]) => name), [
      "/obsidion/plyg/deployments/abcdefgh/resolver-service/DATABASE_URL",
      "/obsidion/plyg/deployments/migr-b/resolver-service/DATABASE_URL",
    ])
    assert.equal(new Set(resolverDbs.map(([, url]) => url.password)).size, 2)
    const resolverSql = readFileSync(join(root, "sql"), "utf8")
    for (const [, url] of resolverDbs) {
      assert.equal(url.pathname, `/${url.username}`)
      assert.equal(url.search, "")
      assert.ok(resolverSql.includes(`REVOKE CONNECT ON DATABASE "${url.username}" FROM PUBLIC`))
      assert.ok(resolverSql.includes(`GRANT CONNECT ON DATABASE "${url.username}" TO "${url.username}"`))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
