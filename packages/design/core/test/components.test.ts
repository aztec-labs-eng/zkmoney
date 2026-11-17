import assert from "node:assert/strict"
import { test } from "node:test"
import { components as inventory, type ComponentEntry } from "../src/components.ts"

const components: Record<string, ComponentEntry> = inventory

test("every component names a platform, and no export stands for two components", () => {
  for (const platform of ["web", "native"] as const) {
    const names = Object.values(components).flatMap((entry) => entry[platform] ?? [])
    assert.deepEqual(
      names.filter((name, i) => names.indexOf(name) !== i),
      [],
      platform,
    )
  }
  for (const [name, entry] of Object.entries(components)) assert.ok(entry.web ?? entry.native, name)
})
