import { describe, expect, it, vi } from "vitest"

vi.mock("../lib/eligibility/prover/inputs", () => ({ buildEligibilityInputs: async () => ({}) }))
const proving = vi.hoisted(() => ({ proveEligibility: vi.fn() }))
vi.mock("../lib/eligibility/prover/prove", () => proving)

const workerScope = { onmessage: null as null | ((e: object) => unknown), postMessage: vi.fn() }
vi.stubGlobal("self", workerScope)
await import("../lib/eligibility/prover/worker")

let workerError: { message?: string } | null = null
vi.stubGlobal(
  "Worker",
  class {
    onmessage: ((event: { data: unknown }) => void) | null = null
    onerror: ((event: { message?: string }) => void) | null = null
    postMessage(data: unknown) {
      if (workerError) return queueMicrotask(() => this.onerror?.(workerError!))
      workerScope.postMessage.mockImplementationOnce((reply) => this.onmessage?.({ data: reply }))
      void workerScope.onmessage!({ data })
    }
    terminate() {}
  },
)
const { generateProof, ProofNetworkError } = await import("../lib/eligibility/prover")

const prove = () => generateProof({ signature: "0x", category: 1, checker: {} as never })

describe("generateProof", () => {
  it.each([
    [new TypeError("Failed to fetch"), true],
    [new TypeError("NetworkError when attempting to fetch resource."), true],
    [Object.assign(new TypeError("Load failed"), { stack: undefined }), true],
    [new Error("Cannot satisfy constraint"), false],
    [new TypeError("Cannot read properties of undefined (reading 'x')"), false],
  ])("keeps the text of %s and flags a failed download: %s", async (cause, network) => {
    proving.proveEligibility.mockRejectedValueOnce(cause)
    const error = await prove().catch((err: unknown) => err)
    expect(error instanceof ProofNetworkError).toBe(network)
    expect((error as Error).message).toBe(cause.message)
  })

  it("flags a worker whose script fails to load", async () => {
    workerError = {}
    await expect(prove()).rejects.toBeInstanceOf(ProofNetworkError)
    workerError = null
  })
})
