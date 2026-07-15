import { describe, expect, it } from "vitest"
import fs from "fs"
import path from "path"
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveV4Generation } = require("../metroResolvers/generationV4Resolver")

/**
 * Resolver check against the real v4 install (generations/v4 — isolated npm
 * install of published v4 tarballs, node_modules gitignored). Skips cleanly
 * when the install hasn't been run on this machine.
 */
const V4_ROOT = path.resolve(__dirname, "../../generations/v4")
const INSTALLED = fs.existsSync(path.join(V4_ROOT, "node_modules/@aztec/aztec.js/package.json"))
// The @obsidion snapshot is cut separately (scripts/snapshot-v4.sh); the base
// @aztec tarball install can exist before it does, so gate the snapshot
// assertion independently.
const SNAPSHOT_CUT = fs.existsSync(path.join(V4_ROOT, "node_modules/@obsidion/contracts/package.json"))

describe.skipIf(!INSTALLED)("generationV4Resolver against the real v4 install", () => {
  const ctx = { originModulePath: "/repo/packages/mobile/obsidion/sdk-mobile-v4/src/index.ts" }

  it("@aztec/aztec.js subpaths resolve into the real v4 physical install at version 4.x", () => {
    // The real v4 aztec.js exports SUBPATHS only (no bare "."), matching how
    // consumers import it (@aztec/aztec.js/abi etc.).
    const r = resolveV4Generation(ctx, "@aztec/aztec.js/abi", { v4Root: V4_ROOT })
    expect(r).not.toBeNull()
    expect(r!.filePath.startsWith(path.join(V4_ROOT, "node_modules"))).toBe(true)
    expect(fs.existsSync(r!.filePath)).toBe(true)
    const pkg = JSON.parse(
      fs.readFileSync(path.join(V4_ROOT, "node_modules/@aztec/aztec.js/package.json"), "utf8"),
    )
    expect(pkg.version.startsWith("4.")).toBe(true)
    // bare specifier has no export in v4 — misses here; the index-level guard
    // (createCustomResolver) only accepts a default resolution inside the v4 tree
    expect(resolveV4Generation(ctx, "@aztec/aztec.js", { v4Root: V4_ROOT })).toBeNull()
  })

  it.skipIf(!SNAPSHOT_CUT)("@obsidion/* resolves into the v4 snapshot, not the shared v5 workspace copy", () => {
    // The frozen sdk snapshot lives in the v4 install; a v4-origin @obsidion
    // import must land there, never on the live v5 workspace package.
    const r = resolveV4Generation(ctx, "@obsidion/contracts", { v4Root: V4_ROOT })
    expect(r).not.toBeNull()
    expect(r!.filePath.startsWith(path.join(V4_ROOT, "node_modules"))).toBe(true)
    expect(fs.existsSync(r!.filePath)).toBe(true)
  })

  it("the shared (v5) install remains a different physical copy", () => {
    const sharedPkgPath = path.resolve(
      __dirname,
      "../node_modules/@aztec/aztec.js/package.json",
    )
    if (!fs.existsSync(sharedPkgPath)) return // hoisted elsewhere — path assert above suffices
    const shared = JSON.parse(fs.readFileSync(sharedPkgPath, "utf8"))
    expect(shared.version.startsWith("5.")).toBe(true)
  })

  it("@aztec/foundation/crypto/poseidon resolves to the foundation-v4 crypto graft", () => {
    const r = resolveV4Generation(ctx, "@aztec/foundation/crypto/poseidon", { v4Root: V4_ROOT })
    expect(r).not.toBeNull()
    expect(r!.filePath.endsWith("aztec/foundation-v4/src/crypto/poseidon/index.ts")).toBe(true)
    expect(fs.existsSync(r!.filePath)).toBe(true)
  })

  it("wildcard-exports subpaths (@oxide/*) resolve into the v4 install, never the v5 vendor copy", () => {
    // The @oxide packages export "./*": "./dest/*" — an exact-key miss must not
    // fall through to shared resolution (that serves the NIGHTLY oxide-client to
    // the frozen stack: fromFieldUnsafe instead of v4 fromField).
    const r = resolveV4Generation(ctx, "@oxide/oxide-client/token_operations_collector.js", {
      v4Root: V4_ROOT,
    })
    expect(r).not.toBeNull()
    expect(
      r!.filePath.endsWith("node_modules/@oxide/oxide-client/dest/token_operations_collector.js"),
    ).toBe(true)
    expect(r!.filePath.startsWith(path.join(V4_ROOT, "node_modules"))).toBe(true)
    expect(fs.existsSync(r!.filePath)).toBe(true)
  })
})
