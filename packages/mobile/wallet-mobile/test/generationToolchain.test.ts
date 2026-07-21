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
  bindGenerationToolchainUnlocked,
  isCanonicalToolchainActive,
  withCanonicalToolchainLease,
  withFrozenToolchainLease,
  type GenerationToolchain,
} from "../src/platform/generationToolchain"

const fakeToolchain = { simulator: {}, prover: {} } as unknown as GenerationToolchain

describe("generationToolchain registry", () => {
  it("registers the real factory for a generation marked nativeRuntime", () => {
    registerToolchains([{ version: 111, nativeRuntime: true }], () => fakeToolchain)
    expect(bindGenerationToolchainUnlocked(111)).toBe(fakeToolchain)
  })

  it("fail-loud stubs a generation with no native fork", () => {
    registerToolchains([{ version: 222 }], () => fakeToolchain)
    expect(() => bindGenerationToolchainUnlocked(222)).toThrow(/not packaged in this binary/)
  })

  it("throws for a version that was never registered", () => {
    expect(() => bindGenerationToolchainUnlocked(999)).toThrow(/No native toolchain registered/)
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
    bindGenerationToolchainUnlocked(canonical.version)
    expect(isCanonicalToolchainActive()).toBe(true)
    bindGenerationToolchainUnlocked(111)
    expect(isCanonicalToolchainActive()).toBe(false)
    bindGenerationToolchainUnlocked(canonical.version)
    expect(isCanonicalToolchainActive()).toBe(true)
  })
})

describe("toolchain lease", () => {
  const CANONICAL = GENERATIONS.find((g) => g.status === "canonical")!.version
  const FROZEN = GENERATIONS.find((g) => g.status === "frozen")!.version

  const register = () =>
    registerToolchains(
      [
        { version: CANONICAL, nativeRuntime: true },
        { version: FROZEN, nativeRuntime: true },
      ],
      () => fakeToolchain,
    )

  const deferred = () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    return { gate, release }
  }

  it("holds a canonical pass off until an active frozen window exits", async () => {
    register()
    const order: string[] = []
    const { gate, release } = deferred()

    const frozen = withFrozenToolchainLease(FROZEN, async () => {
      order.push("frozen:start")
      await gate
      order.push("frozen:end")
    })
    // Queued behind the frozen window rather than running against the v4 binding.
    const canonical = withCanonicalToolchainLease(async () => order.push("canonical"))

    release()
    await Promise.all([frozen, canonical])
    expect(order).toEqual(["frozen:start", "frozen:end", "canonical"])
  })

  it("makes a frozen window wait for in-flight canonical work to drain", async () => {
    register()
    const order: string[] = []
    const { gate, release } = deferred()

    const canonical = withCanonicalToolchainLease(async () => {
      order.push("canonical:start")
      await gate
      order.push("canonical:end")
    })
    const frozen = withFrozenToolchainLease(FROZEN, async () => order.push("frozen"))

    release()
    await Promise.all([canonical, frozen])
    expect(order).toEqual(["canonical:start", "canonical:end", "frozen"])
  })

  it("lets canonical passes share the lease", async () => {
    register()
    const { gate, release } = deferred()
    let both = 0
    const a = withCanonicalToolchainLease(async () => {
      both++
      await gate
    })
    const b = withCanonicalToolchainLease(async () => {
      both++
    })
    await b
    // b completed while a still holds — shared, not serialized.
    expect(both).toBe(2)
    release()
    await a
  })

  // The deadlock this design exists to avoid: boot and the canonical restore both bind from
  // inside the frozen window, and taking the lease again there would wait on a held lock.
  it("survives runtime boot and canonical restore inside one frozen window", async () => {
    register()
    await expect(
      withFrozenToolchainLease(FROZEN, async () => {
        await bindGenerationToolchainUnlocked(FROZEN)
        await bindGenerationToolchainUnlocked(CANONICAL)
        return "done"
      }),
    ).resolves.toBe("done")
  })

  it("releases the lease when the leased body throws", async () => {
    register()
    await expect(
      withFrozenToolchainLease(FROZEN, async () => {
        throw new Error("proving failed")
      }),
    ).rejects.toThrow("proving failed")
    // A leaked writer lock would hang this instead.
    await expect(withCanonicalToolchainLease(async () => "ok")).resolves.toBe("ok")
  })
})
