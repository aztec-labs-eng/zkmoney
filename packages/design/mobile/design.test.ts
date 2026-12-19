import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { components } from "../core/src/components.ts"

const ds = dirname(fileURLToPath(import.meta.url))

test("ds exports the components the inventory gives the app, and no others", () => {
  const index = readFileSync(resolve(ds, "index.ts"), "utf8")
  const exported = [...index.matchAll(/^export \{([^}]*)\}/gm)]
    .flatMap(([, names = ""]) => names.split(",").map((name) => name.trim()))
    .filter((name) => /^[A-Z][a-z]/.test(name))
  const listed = Object.values(components).flatMap((entry) =>
    "native" in entry ? [entry.native] : [],
  )
  assert.deepEqual(exported.sort(), listed.sort())
})
