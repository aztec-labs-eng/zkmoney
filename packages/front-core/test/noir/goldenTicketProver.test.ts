/** The ticket prover reports its proof's phases on the signup stream, with no device class. */
import { describe, expect, it, vi } from "vitest"
import { browserGoldenTicketProver } from "../../src/noir/goldenTicketProver"

const h = vi.hoisted(() => ({
  acvm: {
    default: async () => {},
    compressWitness: () => new Uint8Array([1]),
    executeCircuit: async () => new Map(),
  },
  abi: { default: async () => {}, abiEncode: () => new Map() },
}))

vi.mock("@aztec-foundation/noir-acvm_js/web/acvm_js.js", () => h.acvm) // debt-check-ignore: the base mocked web's noirProver.ts here; abiEncode and executeCircuit take no seam
vi.mock("@aztec-foundation/noir-noirc_abi/web/noirc_abi_wasm.js", () => h.abi) // debt-check-ignore: the base mocked web's noirProver.ts here; abiEncode and executeCircuit take no seam

describe("browserGoldenTicketProver", () => {
  it("reports the phases a failed proof finished and still fails", async () => {
    const oom = new RangeError("Out of memory")
    const telemetry = { onboardingEvent: vi.fn() }
    const reads = [10_000, 10_000, 10_090, 11_000, 11_250]
    const prover = browserGoldenTicketProver(
      async () => {},
      () => Promise.reject(oom),
      telemetry,
      () => reads.shift()!,
    )
    await expect(prover.prove({})).rejects.toBe(oom)
    expect(telemetry.onboardingEvent).toHaveBeenCalledOnce()
    const [event, props] = telemetry.onboardingEvent.mock.calls[0]!
    expect(event).toBe("golden_ticket_proof")
    expect(JSON.parse(JSON.stringify(props))).toEqual({
      status: "failed",
      wasm_ms: 90,
      witness_ms: 910,
      total_ms: 1_250,
    })
  })
})
