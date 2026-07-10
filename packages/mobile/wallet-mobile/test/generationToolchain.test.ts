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

import {
  registerToolchains,
  getGenerationToolchain,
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
})
