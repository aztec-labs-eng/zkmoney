import assert from "node:assert/strict"
import { test } from "node:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

test("database bootstrap creates sibling-owned databases and credentials using the derived namespaces", () => {
  const root = mkdtempSync(join(tmpdir(), "playground-database-"))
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
else if (args[0] === "ssm" && args[1] === "put-parameter") {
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
      RDS_ENDPOINT: "playground.example.invalid",
      RDS_MASTER_SECRET_ARN: "test-secret",
      CAPTURE: join(root, "ssm"),
      SQL_CAPTURE: join(root, "sql"),
    }
    const script = resolve(import.meta.dirname, "../../../../iac/scripts/rds-bootstrap.sh")
    for (const installation of ["abcdefgh", "migr-b"]) {
      const result = spawnSync("bash", [script], {
        env: { ...env, TARGET_INSTALLATION: installation },
        encoding: "utf8",
      })
      assert.equal(result.status, 0, result.stderr)
    }
    const tooLong = spawnSync("bash", [script], {
      env: { ...env, TARGET_INSTALLATION: "abcdefghi" },
      encoding: "utf8",
    })
    assert.notEqual(tooLong.status, 0)
    assert.match(tooLong.stderr, /Invalid database installation/)
    const credentials = readFileSync(join(root, "ssm"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.equal(credentials.length, 4)
    for (const [i, installation] of ["abcdefgh", "migr-b"].entries()) {
      for (const [j, service] of ["account-service", "zkmoney-api"].entries()) {
        const credential = credentials[i * 2 + j]
        const database = `plyg_${installation.replaceAll("-", "_")}_${service.replaceAll("-", "_")}`
        assert.equal(
          credential.name,
          `/obsidion/plyg/deployments/${installation}/${service}/DATABASE_URL`,
        )
        const url = new URL(credential.value)
        assert.equal(url.username, database)
        assert.equal(url.pathname, `/${database}`)
        assert.equal(url.hostname, "playground.example.invalid")
      }
    }
    const sql = readFileSync(join(root, "sql"), "utf8")
    assert.match(sql, /REVOKE CONNECT ON DATABASE "plyg_abcdefgh_account_service" FROM PUBLIC/)
    assert.match(sql, /CREATE ROLE "zkmoney_reporting" NOLOGIN/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
