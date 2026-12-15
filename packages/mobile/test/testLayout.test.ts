import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src")

test("no test sits under src/, since pnpm test runs only the tests under test/", () => {
  const stray = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) =>
    /\.test\.tsx?$/.test(file),
  )
  assert.deepEqual(stray, [], "move each one to the same path under test/")
})
