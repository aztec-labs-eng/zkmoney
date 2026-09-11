import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

it("provisions and replays the actual reader SQL and refuses role reuse for another database", () => {
  const script = readFileSync(new URL("../../../../../iac/scripts/cloud-console-reader.sh", import.meta.url), "utf8")
  const python = script.split("python3 - <<'PY' | psql --no-psqlrc --set ON_ERROR_STOP=1\n")[1].split("\nPY")[0]
  const env = { ...process.env, PGHOST: "localhost", PGDATABASE: "staging", VERIFIED_REPORT_ENVIRONMENT: "staging", CLOUD_CONSOLE_READER_ROLE: "cloud-console-error-report-reader-provision", CLOUD_CONSOLE_READER_PASSWORD: "fixture-password" }
  const sql = execFileSync("python3", ["-c", python], { env })
  const run = (input: Buffer) => execFileSync("docker", ["exec", "-i", "cloud-console-test-db", "psql", "-U", "postgres", "-d", "staging", "-v", "ON_ERROR_STOP=1"], { input, stdio: ["pipe", "pipe", "pipe"] })
  expect(() => run(sql)).not.toThrow()
  expect(() => run(sql)).not.toThrow()
  const foreign = execFileSync("python3", ["-c", python], { env: { ...env, PGDATABASE: "production", VERIFIED_REPORT_ENVIRONMENT: "production" } })
  expect(() => run(foreign)).toThrow()
})
