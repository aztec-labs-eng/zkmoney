/**
 * The objects walk over the demo PDF, every leaf executed: each accepts the witness the planner
 * built and leaves the state the planner's mirror reached, so the leaves can prove abreast. Proving
 * and the fold are `prove.node.test.ts`'s, behind `PROVE=1`.
 */

import { Noir } from "@aztec/noir-noir_js"
import { describe, expect, it } from "vitest"

import { readArtifact } from "../tree/nodePort"
import { INVOICE_LINES } from "../e2e/invoice"
import { pdfInvoice } from "../e2e/pdf"
import { planObjects } from "../../src/prove/objects/plan"
import { pagesFold } from "../../src/prove/objects/state"
import { toField } from "../../src/prove/tree/field"

describe("the objects walk over the demo PDF", () => {
  it("chains every leaf's state into the next", async () => {
    const plan = await planObjects(pdfInvoice(INVOICE_LINES, 3600))
    expect(plan.leaves.map((l) => l.circuit)).toEqual([
      "objectsFile",
      "objectsXref",
      "objectsOpen",
      "objectsVisit",
      "objectsVisit",
      "objectsFont",
    ])
    expect(plan.pagesCommit).toBe(pagesFold(plan.contents, [plan.fontsCommit], plan.streams))

    let prev = 0n
    for (const leaf of plan.leaves) {
      const { returnValue } = await new Noir(readArtifact(leaf.circuit)).execute({
        ...leaf.inputs,
        keys_commit: toField(7),
      } as never)
      const step = returnValue as { state_in: string; state_out: string; keys_commit: string }
      expect(BigInt(step.state_in), `${leaf.circuit} state_in`).toBe(prev)
      expect(BigInt(step.state_out), `${leaf.circuit} state_out`).toBe(leaf.stateOut)
      expect(BigInt(step.keys_commit)).toBe(7n)
      prev = leaf.stateOut
    }
  }, 600_000)
})
