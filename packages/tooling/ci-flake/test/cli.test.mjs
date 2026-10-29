import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../src/cli.mjs")

test("triage reads only each artifact's flake report and skips unreadable ones", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "ci-flake-cli-"))
  try {
    const report = {
      schema: "obsidion.flake-report",
      version: 1,
      run: { runId: 1, runAttempt: 1 },
      artifact: "flake-report-a-1",
      units: [],
      tests: [],
    }
    mkdirSync(resolve(dir, "flake-report-a-1/units/u/attempt-1"), { recursive: true })
    writeFileSync(resolve(dir, "flake-report-a-1/report.json"), JSON.stringify(report))
    // A runner's own report, cut short when its job stopped.
    writeFileSync(resolve(dir, "flake-report-a-1/units/u/attempt-1/report.json"), '{"testRes')
    mkdirSync(resolve(dir, "flake-report-b-1"))
    writeFileSync(resolve(dir, "flake-report-b-1/report.json"), "{")
    const result = spawnSync(
      process.execPath,
      [cli, "triage", "--reports", dir, "--attempt", "1", "--dry-run", "true"],
      { encoding: "utf8" },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), [])
    assert.match(result.stderr, /Skipping .*flake-report-b-1\/report.json/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
