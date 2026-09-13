import { describe, expect, it } from "vitest"
import { legacyInvoiceProof } from "./legacyInvoiceProof"
import { boundFixture, proofFields } from "../../test/tree/boundFixtures"
import type { StoredProof } from "../prove/queue/store"
const fixture = (): StoredProof => {
  const { proof, claim } = boundFixture()
  return {
    leaves: [{ claim: claim.range, proofFields: proofFields() }],
    keys: { leaf: proof.keys[0]!, leafFinal: proof.keys[1]!, leafB64: proof.keys[2]! },
    attachment: null,
  } as StoredProof
}
describe("legacy service proof transport", () => {
  it("preserves ordinary text proofs", () => {
    const stored = fixture()
    expect(legacyInvoiceProof("raw", stored)).toMatchObject({ raw: "raw", keys: stored.keys })
  })
  it.each(["boundBody", "format", "attachment"] as const)(
    "refuses PDF %s before legacy public inputs are emitted",
    (field) => {
      const stored = fixture()
      Object.assign(stored, { [field]: field === "format" ? "pdf-bound-v2" : {} })
      expect(() => legacyInvoiceProof("raw", stored)).toThrow(/browser wallet handoff/)
    },
  )
})
