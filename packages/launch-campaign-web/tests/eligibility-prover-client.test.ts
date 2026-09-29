import { afterAll, describe, expect, it, vi } from "vitest"
import type { EligibilityChecker } from "../lib/eligibility/local-check"

vi.mock("../lib/eligibility/prover/inputs", () => ({
  buildEligibilityInputs: vi.fn(async () => ({ inputs: {}, merkleRoot: "0x01" })),
}))
const proving = vi.hoisted(() => ({ proveEligibility: vi.fn() }))
vi.mock("../lib/eligibility/prover/prove", () => proving)

const workerScope = {
  onmessage: null as ((event: { data: unknown }) => Promise<void>) | null,
  postMessage: vi.fn(),
}
vi.stubGlobal("self", workerScope)
await import("../lib/eligibility/prover/worker")

vi.stubGlobal(
  "Worker",
  class {
    onmessage: ((event: { data: unknown }) => void) | null = null
    postMessage(data: unknown) {
      workerScope.postMessage.mockImplementationOnce((reply) => this.onmessage?.({ data: reply }))
      void workerScope.onmessage!({ data })
    }
    terminate() {}
  },
)
const { generateProof, ProofNetworkError } = await import("../lib/eligibility/prover")

afterAll(() => vi.unstubAllGlobals())

const prove = () =>
  generateProof({ signature: "0x", category: 1, checker: {} as EligibilityChecker })

const safariLoadFailed = Object.assign(new TypeError("Load failed"), { stack: undefined })

describe("generateProof", () => {
  it.each([
    [new TypeError("Failed to fetch"), true],
    [new TypeError("NetworkError when attempting to fetch resource."), true],
    [safariLoadFailed, true],
    [new Error("Cannot satisfy constraint"), false],
    [new TypeError("Cannot read properties of undefined (reading 'x')"), false],
  ])("keeps the text of %s and flags a failed download: %s", async (cause, network) => {
    proving.proveEligibility.mockRejectedValueOnce(cause)
    const error = await prove().catch((err: unknown) => err)
    expect(error instanceof ProofNetworkError).toBe(network)
    expect((error as Error).message).toBe(cause.message)
  })
})
