import { describe, expect, it } from "vitest"
import path from "path"
// plain CJS module — the same file metro loads
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveV4Generation, isV4Origin } = require("../metroResolvers/generationV4Resolver")

const V4_ROOT = path.resolve(__dirname, "fixtures/generations-v4")
const opts = { v4Root: V4_ROOT }

// Origins
const V4_WRAPPER_ORIGIN = "/repo/packages/mobile/obsidion/sdk-mobile-v4/src/index.ts"
const V4_TRANSITIVE_ORIGIN = path.join(V4_ROOT, "node_modules/@aztec/aztec.js/index.js")
const SHARED_ORIGIN = "/repo/packages/mobile/obsidion/sdk-mobile/src/index.ts"

const ctx = (originModulePath: string) => ({ originModulePath })

describe("generationV4Resolver", () => {
  it("v4-origin @aztec/aztec.js resolves to the v4 physical copy", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/aztec.js", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@aztec/aztec.js/index.js"))
    // the resolved copy self-identifies as v4 (version-distinguishing assert)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).AZTEC_STACK_VERSION).toBe("v4")
  })

  it("TRANSITIVE: a native-fork import from inside v4 aztec.js resolves to the v4 fork, not the shared one", () => {
    const r = resolveV4Generation(ctx(V4_TRANSITIVE_ORIGIN), "@aztec/foundation", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@aztec/foundation/index.js"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).FORK).toBe("v4-native-fork")
    // and NOT the shared workspace fork path
    expect(r!.filePath).not.toContain(`${path.sep}aztec${path.sep}foundation${path.sep}dest`)
  })

  it("subpath exports walk within the v4 install", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/foundation/fields", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@aztec/foundation/fields/index.js"))
  })

  it("non-v4 origins decline (shared stack resolution untouched)", () => {
    expect(resolveV4Generation(ctx(SHARED_ORIGIN), "@aztec/aztec.js", opts)).toBeNull()
    expect(resolveV4Generation({ originModulePath: undefined }, "@aztec/aztec.js", opts)).toBeNull()
  })

  it("non-versioned-scope imports from v4 origins decline (RN/polyfills stay shared)", () => {
    expect(resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "react-native-fs", opts)).toBeNull()
  })

  it("v4-origin @obsidion/* resolves to the v4 snapshot copy", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@obsidion/contracts", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@obsidion/contracts/index.js"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).OBSIDION_STACK_VERSION).toBe("v4")
  })

  it("v4-origin @oxide/* resolves to the v4 snapshot copy, including subpaths", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@oxide/oxide-client", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@oxide/oxide-client/index.js"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).OXIDE_STACK_VERSION).toBe("v4")
    const sub = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@oxide/oxide-client/spend_metadata.js", opts)
    expect(sub?.filePath).toBe(
      path.join(V4_ROOT, "node_modules/@oxide/oxide-client/spend_metadata.js"),
    )
  })

  it("non-v4-origin @obsidion/* is untouched (shared v5 resolution)", () => {
    expect(resolveV4Generation(ctx(SHARED_ORIGIN), "@obsidion/contracts", opts)).toBeNull()
  })

  it("a package missing from the v4 install falls through loudly rather than mis-resolving", () => {
    expect(resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/stdlib", opts)).toBeNull()
    expect(resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@obsidion/sdk-impl-v4", opts)).toBeNull()
  })

  it("isV4Origin recognizes the wrapper marker and anything under the v4 root", () => {
    expect(isV4Origin(V4_WRAPPER_ORIGIN, V4_ROOT)).toBe(true)
    expect(isV4Origin(V4_TRANSITIVE_ORIGIN, V4_ROOT)).toBe(true)
    expect(isV4Origin(SHARED_ORIGIN, V4_ROOT)).toBe(false)
  })
})
