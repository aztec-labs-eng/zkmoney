import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"

import { assembleContext } from "./image_context.mjs"

// Two checkouts with one file per path, each file holding its own path.
function checkouts(files) {
  const dir = mkdtempSync(join(tmpdir(), "relayer-image-"))
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), file)
  }
  return { dir, aztecRelay: join(dir, "relay"), oxide: join(dir, "oxide"), out: join(dir, "out") }
}

function ignoreFile(dir, lines) {
  const path = join(dir, "Dockerfile.dockerignore")
  writeFileSync(path, lines.join("\n"))
  return path
}

const files = [
  "relay/yarn-project/package.json",
  "relay/yarn-project/relayer/package.json",
  "relay/yarn-project/relayer/dest/main.js",
  "relay/yarn-project/relayer/src/main.ts",
  "relay/yarn-project/vendor/oxide/yarn-project/oxide-lib/dest/stale.js",
  "oxide/yarn-project/oxide-lib/package.json",
  "oxide/yarn-project/oxide-lib/dest/index.js",
  "oxide/yarn-project/oxide-lib/src/index.ts",
]
const allowed = [
  "*",
  "!/yarn-project/package.json",
  "!/yarn-project/*/package.json",
  "!/yarn-project/relayer/dest/",
  "!/yarn-project/vendor/oxide/yarn-project/*/package.json",
  "!/yarn-project/vendor/oxide/yarn-project/oxide-lib/dest/",
]

test("the context holds what the ignore file allows, with Oxide from the wallet's checkout", () => {
  const { dir, aztecRelay, oxide, out } = checkouts(files)
  assembleContext({ dockerignore: ignoreFile(dir, allowed), aztecRelay, oxide, out })
  const copied = readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(out.length + 1))
    .sort()
  assert.deepEqual(copied, [
    "yarn-project/package.json",
    "yarn-project/relayer/dest/main.js",
    "yarn-project/relayer/package.json",
    "yarn-project/vendor/oxide/yarn-project/oxide-lib/dest/index.js",
    "yarn-project/vendor/oxide/yarn-project/oxide-lib/package.json",
  ])
  assert.equal(
    readFileSync(
      join(out, "yarn-project/vendor/oxide/yarn-project/oxide-lib/dest/index.js"),
      "utf8",
    ),
    "oxide/yarn-project/oxide-lib/dest/index.js",
  )
})

const refused = [
  ["an entry with no built output", [...allowed, "!/yarn-project/relay-lib/dest/"]],
  ["a file that does not ignore everything first", allowed.slice(1)],
  ["a line that ignores a path again", [...allowed, "/yarn-project/relayer/dest/secret"]],
]
for (const [name, lines] of refused) {
  test(`the context refuses ${name}`, () => {
    const { dir, aztecRelay, oxide, out } = checkouts(files)
    assert.throws(() =>
      assembleContext({ dockerignore: ignoreFile(dir, lines), aztecRelay, oxide, out }),
    )
  })
}
