/**
 * Three corpus shapes as synthetic fixtures, every leaf executed through the compiled circuits and
 * held to the planner's states: an `/Annots` array named by reference, a `/Font` map naming
 * thirteen fonts, and a Type0 font whose two-byte CMap declares its lowest code last.
 */

import { Noir } from "@aztec/noir-noir_js"
import { describe, expect, it } from "vitest"

import { readArtifact } from "../tree/nodePort"
import { planObjects, type ObjectsPlan } from "../../src/prove/objects/plan"
import { toField } from "../../src/prove/tree/field"
import { ANNOTS_REF_BODIES, classicPdf, manyFontsBodies, TYPE0_BODIES } from "./fixtures"

const circuits = new Map<string, Noir>()

async function executeEveryLeaf(pdf: Uint8Array): Promise<ObjectsPlan> {
  const plan = await planObjects(pdf)
  for (const leaf of plan.leaves) {
    let circuit = circuits.get(leaf.circuit)
    if (!circuit) circuits.set(leaf.circuit, (circuit = new Noir(readArtifact(leaf.circuit))))
    const { returnValue } = await circuit.execute({
      ...leaf.inputs,
      keys_commit: toField(7),
    } as never)
    const step = returnValue as { state_in: string; state_out: string }
    expect(BigInt(step.state_in), `${leaf.circuit} state_in`).toBe(leaf.stateIn)
    expect(BigInt(step.state_out), `${leaf.circuit} state_out`).toBe(leaf.stateOut)
  }
  return plan
}

describe("the objects walk over the corpus shapes", () => {
  it("reads an /Annots array named by reference as its own visit", async () => {
    const plan = await executeEveryLeaf(classicPdf(ANNOTS_REF_BODIES))
    expect(plan.leaves.map((l) => l.circuit)).toEqual([
      "objectsFile",
      "objectsXref",
      "objectsOpen",
      "objectsVisit",
      "objectsVisit",
      "objectsVisit",
      "objectsDraws",
      "objectsFont",
    ])
    expect(plan.draws).toBe(2)
  }, 600_000)

  it("carries thirteen fonts from one map and justifies each", async () => {
    const plan = await executeEveryLeaf(classicPdf(manyFontsBodies(13)))
    expect(plan.fonts).toBe(13)
    expect(plan.leaves.filter((l) => l.circuit === "objectsFont")).toHaveLength(13)
  }, 1_800_000)

  it("justifies a two-byte CMap declared out of order", async () => {
    const plan = await executeEveryLeaf(classicPdf(TYPE0_BODIES))
    expect(plan.fonts).toBe(1)
    expect(plan.leaves.at(-1)!.circuit).toBe("objectsFont")
  }, 600_000)
})
