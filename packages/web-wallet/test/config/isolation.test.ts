// @vitest-environment node
import { expect, it } from "vitest"
import { depositGroup, groupPath, SHARED, withdrawalGroup } from "../../src/config/isolation"
import type { IsolationGroup } from "../../src/config/isolation"

it("gives each group a distinct path segment the launcher accepts", () => {
  const safe = /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/
  const address = "0x00000000000000000000000000000000000000A1"
  expect(groupPath(depositGroup(address))).toBe(`deposit:${address.toLowerCase()}`)
  expect(groupPath(SHARED)).toBe("shared")
  const odd = [
    withdrawalGroup("v5/1:2"),
    withdrawalGroup("v5/1:3"),
    withdrawalGroup("x".repeat(81)),
  ]
  const paths = odd.map(groupPath)
  expect(paths.every((p) => safe.test(p) && p.startsWith("withdrawal:"))).toBe(true)
  expect(new Set(paths).size).toBe(3)
  const bare = ["Odd", "Odd2", ":x"].map((g) => groupPath(g as IsolationGroup))
  expect(bare.every((p) => safe.test(p) && p.startsWith("group:"))).toBe(true)
  expect(new Set(bare).size).toBe(3)
})
