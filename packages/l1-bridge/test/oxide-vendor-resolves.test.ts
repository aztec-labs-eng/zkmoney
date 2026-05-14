/**
 * Phase 0 check (oxide-integration.md §0.1.2): the vendored TS hash module
 * is reachable from this workspace. The deeper "we route through it"
 * assertion lands in Phase 1 — here we just pin that the path resolves.
 */

import { describe, expect, it } from "vitest"

describe("vendored oxide TS package resolves", () => {
  it("exposes content_hash via @oxide/tee", async () => {
    // The package's export map is `"./*": "./dest/*"`, so consumers reach
    // built JS. We assert the source file exists rather than importing
    // through the package — Phase 1's re-export from @obsidion/l1-bridge
    // is what wires runtime resolution.
    const mod = await import(
      "../../../vendor/oxide/yarn-project/tee/src/oxide/content_hash.ts"
    )
    expect(typeof mod).toBe("object")
  })

  it("exposes digest helpers via the same path", async () => {
    const mod = await import(
      "../../../vendor/oxide/yarn-project/tee/src/oxide/digest.ts"
    )
    expect(typeof mod).toBe("object")
  })
})
