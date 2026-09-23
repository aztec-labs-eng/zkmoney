import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const fixturePath = resolve(repoRoot, "packages/core/undeclared-oxide.graph-check-fixture.ts")

test("rejects an undeclared @oxide/* import with the repository-check workspace", () => {
  assert.equal(existsSync(fixturePath), false, `${fixturePath} must not already exist`)

  try {
    writeFileSync(fixturePath, 'import "@oxide/oxide-lib/hash.js"\n')
    const result = spawnSync(process.execPath, ["scripts/check-package-graph.mjs"], {
      cwd: repoRoot,
      encoding: "utf8",
    })

    assert.notEqual(result.status, 0, "the graph check should reject the fixture import")
    assert.match(
      result.stderr,
      /packages\/core\/undeclared-oxide\.graph-check-fixture\.ts imports @oxide\/oxide-lib without declaring it in packages\/core\/package\.json/,
    )
  } finally {
    rmSync(fixturePath, { force: true })
  }
})
