/**
 * The web wallet's golden ticket prover starts bb.js with the iPhone settings on a desktop-mode
 * iPad, for its warm-up and its proof alike, and with none of them on a Mac.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { pageNoirWasm } from "@obsidion/front-core/noir"
import { browserProvers } from "../../src/platform/browserPlatform"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"

const h = vi.hoisted(() => {
  const initSingleton = vi.fn()
  return {
    initSingleton,
    acvm: {
      default: async () => {},
      compressWitness: () => new Uint8Array([1]),
      executeCircuit: async () => new Map(),
    },
    abi: { default: async () => {}, abiEncode: () => new Map() },
    bb: {
      Barretenberg: { initSingleton },
      UltraHonkBackend: class {
        generateProof = async () => ({ proof: new Uint8Array([7]), publicInputs: ["0x1"] })
      },
    },
  }
})

vi.mock("@aztec-foundation/noir-acvm_js/web/acvm_js.js", () => h.acvm) // debt-check-ignore: the base mocked it in web's noirProver.test.ts, whose Mac cases moved here
vi.mock("@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js", () => h.abi) // debt-check-ignore: the base mocked it in web's noirProver.test.ts, whose Mac cases moved here
vi.mock("@aztec-foundation/bb.js", () => h.bb) // debt-check-ignore: the base mocked it in web's noirProver.test.ts, whose Mac cases moved here

/** The settings of every bb.js start a ticket proof and the warm-up before it made. */
async function startsOnPage() {
  const telemetry = { onboardingEvent: vi.fn() } as never
  const { goldenTicket } = browserProvers(pageNoirWasm(), telemetry, () => ({ now: () => 0 }))
  await goldenTicket.warm()
  await goldenTicket.prove({})
  return h.initSingleton.mock.calls.map(([options]) => {
    const { memory, srsSize } = options as { memory?: unknown; srsSize?: unknown }
    return { memory, srsSize }
  })
}

describe("browserProvers' golden ticket prover", () => {
  beforeEach(() => h.initSingleton.mockReset().mockResolvedValue({}))
  afterEach(offMacUserAgent)

  it.each([
    ["a desktop-mode iPad, with the iPhone settings", 5, IPHONE_BB_SETTINGS],
    ["a Mac, with none of them", 0, {}],
  ])("starts bb.js for the warm-up and the proof on %s", async (_device, touchPoints, settings) => {
    onMacUserAgent(touchPoints)
    expect(await startsOnPage()).toEqual([settings, settings])
  })
})
