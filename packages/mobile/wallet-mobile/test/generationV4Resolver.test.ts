import { describe, expect, it } from "vitest"
import path from "path"
// plain CJS module — the same file metro loads
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveV4Generation, isV4Origin, resolveOxideCircuitJson } = require("../metroResolvers/generationV4Resolver")

const V4_ROOT = path.resolve(__dirname, "fixtures/generations-v4")
const MOBILE_FORKS_ROOT = path.resolve(__dirname, "fixtures/mobile-forks")
const FV4_CRYPTO = path.resolve(__dirname, "fixtures/foundation-v4-crypto")
const opts = { v4Root: V4_ROOT }
const optsWithNativeForks = {
  ...opts,
  nativeForkShadowDirs: {
    "@aztec/bb.js": path.join(MOBILE_FORKS_ROOT, "aztec-bb-js"),
  },
}
const optsWithCryptoGraft = {
  ...opts,
  foundationV4CryptoDir: FV4_CRYPTO,
  foundationV4Crypto: new Set(["poseidon"]),
}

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

  it("TRANSITIVE: a foundation import from inside v4 aztec.js stays on the v4 copy (schemas/zod-v3 + v4 Fr intact)", () => {
    const r = resolveV4Generation(ctx(V4_TRANSITIVE_ORIGIN), "@aztec/foundation", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@aztec/foundation/index.js"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).FORK).toBe("v4-native-fork")
  })

  it("foundation subpaths (schemas/fields) stay on the v4 install — NOT shadowed (keeps zod-v3)", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/foundation/fields", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@aztec/foundation/fields/index.js"))
  })

  it("shadows v4-origin proving packages to the mobile native forks", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/bb.js", optsWithNativeForks)
    expect(r?.filePath).toBe(
      path.join(MOBILE_FORKS_ROOT, "aztec-bb-js/index.js"),
    )
    expect(r!.filePath).not.toContain(
      path.join("fixtures", "generations-v4", "node_modules/@aztec/bb.js"),
    )
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).FORK).toBe("mobile-native-bb")
  })

  it("grafts v4-origin foundation bb-crypto to the native v4 crypto module (poseidon), leaving schemas on v4", () => {
    const r = resolveV4Generation(
      ctx(V4_WRAPPER_ORIGIN),
      "@aztec/foundation/crypto/poseidon",
      optsWithCryptoGraft,
    )
    expect(r?.filePath).toBe(path.join(FV4_CRYPTO, "poseidon/index.ts"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).FORK).toBe("v4-native-crypto")
  })

  it("non-grafted foundation crypto (sha256) stays on the v4 install", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@aztec/foundation/crypto/sha256", optsWithCryptoGraft)
    expect(r?.filePath).toBe(
      path.join(V4_ROOT, "node_modules/@aztec/foundation/crypto/sha256/index.js"),
    )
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

  it("expands exports[\"./*\"] → dest/* (real @oxide package layout)", () => {
    const r = resolveV4Generation(ctx(V4_WRAPPER_ORIGIN), "@oxide/oxide-lib/hash.js", opts)
    expect(r?.filePath).toBe(path.join(V4_ROOT, "node_modules/@oxide/oxide-lib/dest/hash.js"))
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(r!.filePath).OXIDE_LIB).toBe("v4-dest-wildcard")
  })

  it("v4 refund-proof artifact hits the v4 snapshot circuit; everyone else stays on vendor", () => {
    const fs = require("fs")
    const vendorRoot = path.resolve(__dirname, "fixtures/vendor-oxide-noir-projects")
    const v4Circuit = path.join(V4_ROOT, "oxide/noir-projects/frozen_notes_refund/target/frozen_notes_refund.json")
    const vendorCircuit = path.join(vendorRoot, "frozen_notes_refund/target/frozen_notes_refund.json")
    fs.mkdirSync(path.dirname(v4Circuit), { recursive: true })
    fs.mkdirSync(path.dirname(vendorCircuit), { recursive: true })
    fs.writeFileSync(v4Circuit, JSON.stringify({ abi: { parameters: [{ name: "notes", shape: "npk_m" }] } }))
    fs.writeFileSync(vendorCircuit, JSON.stringify({ abi: { parameters: [{ name: "notes", shape: "npk_m_hash" }] } }))

    const circuitImport = "../../../../noir-projects/frozen_notes_refund/target/frozen_notes_refund.json"
    const optsCircuit = { v4Root: V4_ROOT, vendorOxideNoirProjects: vendorRoot }

    // Explicit: only the frozen refund-proof package.
    const refundProofOrigin = path.join(
      V4_ROOT,
      "oxide/yarn-project/refund-proof/dest/frozen_notes_refund/artifact.js",
    )
    const fromRefundProof = resolveOxideCircuitJson(ctx(refundProofOrigin), circuitImport, optsCircuit)
    expect(fromRefundProof?.filePath).toBe(v4Circuit)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(require(fromRefundProof!.filePath).abi.parameters[0].shape).toBe("npk_m")

    // Shared stack → vendor.
    const fromShared = resolveOxideCircuitJson(ctx(SHARED_ORIGIN), circuitImport, optsCircuit)
    expect(fromShared?.filePath).toBe(vendorCircuit)

    // Other v4-tree modules (sdk-mobile-v4, oxide-client, …) do NOT opt in.
    const fromSdkMobileV4 = resolveOxideCircuitJson(ctx(V4_WRAPPER_ORIGIN), circuitImport, optsCircuit)
    expect(fromSdkMobileV4?.filePath).toBe(vendorCircuit)
    const fromV4OxideClient = resolveOxideCircuitJson(
      ctx(path.join(V4_ROOT, "oxide/yarn-project/oxide-client/dest/frozen_notes.js")),
      circuitImport,
      optsCircuit,
    )
    expect(fromV4OxideClient?.filePath).toBe(vendorCircuit)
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
