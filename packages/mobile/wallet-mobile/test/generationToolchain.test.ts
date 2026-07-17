import { describe, it, expect, vi } from "vitest"

// Native JSI modules can't load under node — stub them so the module's
// import-time `registerToolchains(GENERATIONS, …)` side effect runs.
vi.mock("@obsidion/aztec-react-native-prover", () => ({
  BBRNPrivateKernelProver: class {
    constructor(public simulator: unknown) {}
  },
}))
vi.mock("@obsidion/aztec-react-native-simulator", () => ({
  ACVMRNSimulator: class {},
}))
// The toolchain imports these for the dual-runtime handle injection; stub so
// the fork modules (which pull react-native) don't load under node.
vi.mock("@aztec/bb.js", () => ({ setBbGeneration: () => {} }))
vi.mock("@aztec/noir-acvm_js", () => ({
  resolveAcvmNative: () => undefined,
  setAcvmGeneration: () => {},
}))
vi.mock("@aztec/noir-noirc_abi", () => ({ setNoircGeneration: () => {} }))
// noir-prover pulls @aztec/bb.js (Nitro) at import — stub the honk seam setter.
vi.mock("../../modules/noir-prover", () => ({ setHonkGeneration: () => {} }))

import { GENERATIONS } from "@obsidion/core/constants"
import {
  registerToolchains,
  getGenerationToolchain,
  isCanonicalToolchainActive,
  type GenerationToolchain,
} from "../src/platform/generationToolchain"

const fakeToolchain = { simulator: {}, prover: {} } as unknown as GenerationToolchain

describe("generationToolchain registry", () => {
  it("registers the real factory for a generation marked nativeRuntime", () => {
    registerToolchains([{ version: 111, nativeRuntime: true }], () => fakeToolchain)
    expect(getGenerationToolchain(111)).toBe(fakeToolchain)
  })

  it("fail-loud stubs a generation with no native fork", () => {
    registerToolchains([{ version: 222 }], () => fakeToolchain)
    expect(() => getGenerationToolchain(222)).toThrow(/not packaged in this binary/)
  })

  it("throws for a version that was never registered", () => {
    expect(() => getGenerationToolchain(999)).toThrow(/No native toolchain registered/)
  })

  it("isCanonicalToolchainActive tracks the last bound generation", () => {
    const canonical = GENERATIONS.find((g) => g.status === "canonical")!
    registerToolchains(
      [
        { version: canonical.version, nativeRuntime: true },
        { version: 111, nativeRuntime: true },
      ],
      () => fakeToolchain,
    )
    getGenerationToolchain(canonical.version)
    expect(isCanonicalToolchainActive()).toBe(true)
    getGenerationToolchain(111)
    expect(isCanonicalToolchainActive()).toBe(false)
    getGenerationToolchain(canonical.version)
    expect(isCanonicalToolchainActive()).toBe(true)
  })
})
