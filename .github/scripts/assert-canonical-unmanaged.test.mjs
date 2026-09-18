import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"

for (const [name, response, expected] of [
  ["allows only an absent ownership object", 'echo "(NoSuchKey)" >&2; exit 1', 0],
  ["refuses an owned canonical destination", "exit 0", 1],
  ["refuses denied observation", 'echo "(AccessDenied)" >&2; exit 1', 1],
  ["refuses a network failure", "exit 255", 1],
]) {
  test(name, () => {
    const directory = mkdtempSync(path.join(tmpdir(), "canonical-guard-"))
    try {
      writeFileSync(path.join(directory, "aws"), `#!/bin/sh\n${response}\n`, { mode: 0o700 })
      const result = spawnSync(
        "bash",
        [".github/scripts/assert-canonical-unmanaged.sh", "wallet-bucket", "eu-west-2"],
        {
          env: { ...process.env, PATH: `${directory}:${process.env.PATH}` },
          encoding: "utf8",
        },
      )
      assert.equal(result.status, expected, result.stderr)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
}
