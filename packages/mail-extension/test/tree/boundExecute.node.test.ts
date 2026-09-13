/** Execute actual bound-leaf constraints. Full recursive proof verification has its own PDF suite. */
import { Noir } from "@aztec/noir-noir_js"
import { describe, expect, it } from "vitest"
import { canonicalPdfMessage, keyFixture, proofFields } from "./boundFixtures"
import { readArtifact } from "./nodePort"
import { proveBoundBody } from "../../src/prove/tree/boundOrchestrate"
import { flattenReturn } from "../../src/prove/tree/field"
import type { CircuitId, ProvingPort } from "../../src/prove/tree/port"

describe("browser witness against compiled bound-leaf constraints", () => {
  it.each([0, 1, 2])("consumes the complete final payload for decoded length modulo3=%i", async (remainder) => {
    const bytes = new Uint8Array(30 + remainder).fill(65)
    const { body, payload } = canonicalPdfMessage(bytes)
    const artifact = readArtifact("leafFinalBound")
    const noir = new Noir(artifact as never)
    let called: CircuitId | null = null
    const port: ProvingPort = {
      vk: async () => keyFixture(),
      prove: async (circuit, inputs) => {
        called = circuit
        expect(circuit).toBe("leafFinalBound")
        const { returnValue } = await noir.execute(inputs as never)
        return { publicInputs: flattenReturn((artifact.abi as any).return_type.abi_type, returnValue), proofFields: proofFields(), executeMs: 0, proveMs: 0 }
      },
      // This suite executes constraints only. No fake proof is admitted by a real verifier here.
      verify: async () => true,
      dispose: async () => {},
    }
    const report = await proveBoundBody(body, payload, port)
    expect(called).toBe("leafFinalBound")
    expect(report.body.root.claim.countOut).toBe(bytes.length)
    expect(report.body.root.claim.decodeOut.padding).toBe(remainder === 0 ? 0 : 2)
    expect(report.body.leafCount).toBe(1)
  }, 120000)
})
