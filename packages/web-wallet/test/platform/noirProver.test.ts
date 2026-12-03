/**
 * The plain-Noir prover takes bb.js's page-wide instance, the one the PXE's ClientIVC prover takes
 * too, and leaves it alive; a warm-up readies it ahead of the proof.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"

const h = vi.hoisted(() => ({
  initACVM: vi.fn(async () => {}),
  initABI: vi.fn(async () => {}),
  api: { destroy: vi.fn(async () => {}) },
  initSingleton: vi.fn(),
  newInstance: vi.fn(),
  generateProof: vi.fn(async () => ({ proof: new Uint8Array([7]), publicInputs: ["0x1"] })),
  backends: [] as unknown[],
}))

vi.mock("@aztec-foundation/noir-acvm_js/web/acvm_js.js", () => ({
  default: h.initACVM,
  compressWitness: () => new Uint8Array([1]),
  executeCircuit: async () => new Map(),
}))
vi.mock("@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js", () => ({
  default: h.initABI,
  abiEncode: () => new Map(),
}))
vi.mock("@aztec-foundation/bb.js", () => ({
  Barretenberg: { initSingleton: h.initSingleton, new: h.newInstance },
  UltraHonkBackend: class {
    constructor(_bytecode: string, api: unknown) {
      h.backends.push(api)
    }
    generateProof = h.generateProof
  },
}))

const CIRCUIT = { bytecode: btoa("bytecode"), abi: {} }

describe("noirProver", () => {
  beforeEach(() => {
    vi.resetModules()
    h.backends.length = 0
    h.initSingleton.mockReset().mockResolvedValue(h.api)
    h.newInstance.mockReset()
    h.api.destroy.mockClear()
    h.initACVM.mockReset().mockResolvedValue(undefined)
  })

  it("proves on the page-wide instance and never destroys it", async () => {
    const { initNoirWasm, proveNoirCircuit } = await import("../../src/platform/noirProver")
    await proveNoirCircuit(CIRCUIT, {}, "test", { wasm: initNoirWasm, now: () => 0 })
    await proveNoirCircuit(CIRCUIT, {}, "test", { wasm: initNoirWasm, now: () => 0 })
    expect(h.backends).toEqual([h.api, h.api])
    expect(h.newInstance).not.toHaveBeenCalled()
    expect(h.api.destroy).not.toHaveBeenCalled()
  })

  it("times each lap on the clock it is given", async () => {
    const { initNoirWasm, proveNoirCircuit } = await import("../../src/platform/noirProver")
    const reads = [1_000, 1_250, 1_600, 2_100, 3_000]
    const laps: [string, number][] = []
    await proveNoirCircuit(CIRCUIT, {}, "test", {
      wasm: initNoirWasm,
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
    const { proveNoirCircuit, warmNoirProver } = await import("../../src/platform/noirProver")
    const wasm = (await import("../../src/platform/noirWasmStart")).pageNoirWasm()
    await expect(warmNoirProver(wasm)).rejects.toBe(failed)
    await expect(
      proveNoirCircuit(CIRCUIT, {}, "test", { wasm, now: () => 0 }),
    ).resolves.toMatchObject({
      publicInputs: ["0x1"],
    })
    expect(h.initACVM).toHaveBeenCalledTimes(2)
  })
})

describe("noirProver's bb.js start on a Mac user agent", () => {
  beforeEach(() => {
    vi.resetModules()
    h.initSingleton.mockReset().mockResolvedValue(h.api)
    h.initACVM.mockReset().mockResolvedValue(undefined)
  })
  afterEach(offMacUserAgent)

  /** The options of every bb.js start a claim proof and the warm-up before it made. */
  async function startsOnPage() {
    const { initNoirWasm, proveNoirCircuit, warmNoirProver } = await import(
      "../../src/platform/noirProver"
    )
    await warmNoirProver(initNoirWasm)
    await proveNoirCircuit(CIRCUIT, {}, "test", { wasm: initNoirWasm, now: () => 0 })
    return h.initSingleton.mock.calls.map(([options]) => options as object)
  }

  it("gives a claim proof on a desktop-mode iPad the iPhone settings", async () => {
    onMacUserAgent(5)
    const starts = await startsOnPage()
    expect(starts).toHaveLength(2)
    for (const options of starts) expect(options).toMatchObject(IPHONE_BB_SETTINGS)
  })

  it("gives a claim proof on a Mac none of them", async () => {
    onMacUserAgent(0)
    const starts = await startsOnPage()
    expect(starts).toHaveLength(2)
    for (const options of starts) {
      expect(options).not.toHaveProperty("memory")
      expect(options).not.toHaveProperty("srsSize")
    }
  })
})
