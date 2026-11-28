import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const RUN_TRACKS = join(dirname(fileURLToPath(import.meta.url)), "../bash/lib/run_tracks.sh")

// The Actions runner reads a workflow command only at the start of a line, leading spaces aside. A
// tagged mask command would print the secret it names.
test("a track's mask commands reach stdout untagged", () => {
  const script = `
    die() { echo "$*" >&2; exit 1; }
    source "$1"
    track deploy printf '%s\\n' '::add-mask::s3cret' '  ::add-mask::indented' 'sending s3cret'
    join_tracks`
  const run = spawnSync("bash", ["-c", script, "bash", RUN_TRACKS], { encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(run.stdout.trimEnd().split("\n"), [
    "::add-mask::s3cret",
    "  ::add-mask::indented",
    "[deploy] sending s3cret",
  ])
})
