/**
 * The plain-Noir prover proves on the bb.js instance its front gives it, such as the page-wide one
 * the PXE's ClientIVC prover takes too, and leaves it alive. A warm-up readies it ahead of the
 * proof.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const initACVM = vi.fn(async () => {})
  const backends: unknown[] = []
  return {
    initACVM,
    api: { destroy: vi.fn(async () => {}) },
    backend: vi.fn(),
    backends,
    acvm: {
      default: initACVM,
      compressWitness: () => new Uint8Array([1]),
      executeCircuit: async () => new Map(),
    },
    abi: { default: async () => {}, abiEncode: () => new Map() },
    bb: {
      UltraHonkBackend: class {
        constructor(_bytecode: string, api: unknown) {
          backends.push(api)
        }
        generateProof = async () => ({ proof: new Uint8Array([7]), publicInputs: ["0x1"] })
      },
    },
  }
})

// eslint-disable-next-line no-restricted-syntax -- ZKM-2188
vi.mock("@aztec-foundation/noir-acvm_js/web/acvm_js.js", () => h.acvm) // debt-check-ignore: moved from web-wallet/test/platform/noirProver.test.ts; mocks a third-party wasm build, not a wallet module
// eslint-disable-next-line no-restricted-syntax -- ZKM-2188
vi.mock("@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js", () => h.abi) // debt-check-ignore: moved from web-wallet/test/platform/noirProver.test.ts; mocks a third-party wasm build, not a wallet module
// eslint-disable-next-line no-restricted-syntax -- ZKM-2188
vi.mock("@aztec-foundation/bb.js", () => h.bb) // debt-check-ignore: moved from web-wallet/test/platform/noirProver.test.ts; mocks a third-party wasm build, not a wallet module

const CIRCUIT = { bytecode: btoa("bytecode"), abi: {} }

describe("noirProver", () => {
  beforeEach(() => {
    vi.resetModules()
    h.backends.length = 0
    h.backend.mockReset().mockResolvedValue(h.api)
    h.api.destroy.mockClear()
    h.initACVM.mockReset().mockResolvedValue(undefined)
  })

  it("proves on the instance its backend gives and never destroys it", async () => {
    const { initNoirWasm, proveNoirCircuit } = await import("../../src/noir/noirProver")
    const options = { wasm: initNoirWasm, backend: h.backend, now: () => 0 }
    await proveNoirCircuit(CIRCUIT, {}, "test", options)
    await proveNoirCircuit(CIRCUIT, {}, "test", options)
    expect(h.backends).toEqual([h.api, h.api])
    expect(h.api.destroy).not.toHaveBeenCalled()
  })

  it("times each lap on the clock it is given", async () => {
    const { initNoirWasm, proveNoirCircuit } = await import("../../src/noir/noirProver")
    const reads = [1_000, 1_250, 1_600, 2_100, 3_000]
    const laps: [string, number][] = []
    await proveNoirCircuit(CIRCUIT, {}, "test", {
      wasm: initNoirWasm,
      backend: h.backend,
      now: () => reads.shift()!,
      onLap: (name, ms) => laps.push([name, ms]),
    })
    expect(laps).toEqual([
      ["wasm", 250],
      ["witness", 600],
      ["backend", 1_100],
      ["proof", 2_000],
    ])
  })

  it("leaves a proof its own wasm init when the page's warm-up failed", async () => {
    const failed = new Error("wasm fetch failed")
    h.initACVM.mockRejectedValueOnce(failed)
    const { proveNoirCircuit, warmNoirProver } = await import("../../src/noir/noirProver")
    const wasm = (await import("../../src/noir/noirWasmStart")).pageNoirWasm()
    await expect(warmNoirProver(wasm, h.backend)).rejects.toBe(failed)
    await expect(
      proveNoirCircuit(CIRCUIT, {}, "test", { wasm, backend: h.backend, now: () => 0 }),
    ).resolves.toMatchObject({
      publicInputs: ["0x1"],
    })
    expect(h.initACVM).toHaveBeenCalledTimes(2)
  })

  it("fails a warm-up whose bb.js start failed", async () => {
    const failed = new Error("bb.js start failed")
    const { initNoirWasm, warmNoirProver } = await import("../../src/noir/noirProver")
    await expect(warmNoirProver(initNoirWasm, () => Promise.reject(failed))).rejects.toBe(failed)
  })
})
