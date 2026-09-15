/**
 * Form XObjects through the compiled `draws` leaf: a text-free form is read in the first slot and
 * the image it wraps in the next leaf; a form inside a form is read under the same rule; a form
 * that shows text, or one outside the first slot, is refused by the circuit itself. Synthetic PDFs
 * only.
 */

import { Noir } from "@aztec/noir-noir_js"
import { beforeAll, describe, expect, it } from "vitest"

import { readArtifact } from "../tree/nodePort"
import { BlockTree, idleRegion } from "../../src/prove/objects/blocks"
import { DRAW_XOBJECT, DRAWS, REGION_BLOCKS, STM_BOUNDS } from "../../src/prove/objects/constants"
import { idleInflate, planObjects, type ObjectsPlan } from "../../src/prove/objects/plan"
import { emptyState, pushDraw, stateInputs } from "../../src/prove/objects/state"
import { parseDeflate } from "../../src/prove/inflate/parse"
import { inflateInputs } from "../../src/prove/inflate/witness"
import { toField } from "../../src/prove/tree/field"
import { classicPdf, NESTED_FORM_BODIES, TEXT_FORM_BODIES, TEXT_FREE_FORM_BODIES } from "./fixtures"

const circuits = new Map<string, Noir>()
let draws: Noir
beforeAll(() => {
  draws = new Noir(readArtifact("objectsDraws"))
})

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

/** Where `<num> 0 obj` sits, and its stream data framed at its `/Length` when it is a stream. */
function objectAt(pdf: Uint8Array, num: number) {
  const text = Buffer.from(pdf).toString("latin1")
  const at = text.indexOf(`\n${num} 0 obj\n`) + 1
  const end = text.indexOf("endobj", at)
  const length = /\/Length (\d+)/.exec(text.slice(at, end))
  if (!length) return { at, raw: null }
  const data = text.indexOf("stream\n", at) + 7
  return { at, raw: pdf.subarray(data, data + Number(length[1])) }
}

/** A `draws` leaf over `nums` from the top of a stack holding exactly them, the first slot's stream inflated. */
function drawsInputs(pdf: Uint8Array, nums: number[]) {
  const tree = new BlockTree(pdf)
  const state = emptyState()
  state.fileRoot = tree.root
  state.fileLen = pdf.length
  state.xrefOffsets = Array<number>(16).fill(0)
  const located = nums.map((num) => objectAt(pdf, num))
  for (const [i, num] of nums.entries()) {
    state.xrefOffsets[num] = located[i]!.at
    state.drawsAcc = pushDraw(state.drawsAcc, num, DRAW_XOBJECT)
    state.drawsCount++
  }
  const at = Array.from({ length: DRAWS }, (_, i) => ({
    live: i < nums.length,
    num: nums[i] ?? 0,
    kind: DRAW_XOBJECT,
    at: { in_objstm: false, at: located[i]?.at ?? 0 },
  }))
  const regions = Array.from({ length: DRAWS }, (_, i) => ({
    object: located[i]
      ? tree.region(located[i]!.at - 1, REGION_BLOCKS.object)
      : idleRegion(REGION_BLOCKS.object),
  }))
  const first = located[0]!.raw
  const form = first ? inflateInputs(parseDeflate(first), STM_BOUNDS) : idleInflate(STM_BOUNDS)
  return {
    state: stateInputs(state),
    stm: Array<number>(STM_BOUNDS.plaintext).fill(0),
    prev: toField(0),
    at,
    regions,
    form,
    keys_commit: toField(7),
  }
}

describe("form XObjects through the draws leaf", () => {
  it("reads a text-free form and then the image it wraps", async () => {
    const plan = await executeEveryLeaf(classicPdf(TEXT_FREE_FORM_BODIES))
    expect(plan.draws).toBe(2)
    expect(plan.leaves.filter((l) => l.circuit === "objectsDraws")).toHaveLength(2)
  }, 600_000)

  it("reads a form drawn inside a form under the same rule", async () => {
    const plan = await executeEveryLeaf(classicPdf(NESTED_FORM_BODIES))
    expect(plan.draws).toBe(3)
    expect(plan.leaves.filter((l) => l.circuit === "objectsDraws")).toHaveLength(3)
  }, 600_000)

  it("refuses a form that shows text, whatever the planner says", async () => {
    const pdf = classicPdf(TEXT_FORM_BODIES)
    await expect(draws.execute(drawsInputs(pdf, [5]) as never)).rejects.toThrow(
      "a form XObject shows text, which no lane reads",
    )
  }, 120_000)

  it("refuses a form outside the first slot", async () => {
    const pdf = classicPdf(TEXT_FREE_FORM_BODIES)
    await expect(draws.execute(drawsInputs(pdf, [6, 5]) as never)).rejects.toThrow(
      "a page draws a form XObject in a slot that reads no content",
    )
  }, 120_000)

  it("refuses a witness that is not the form's stream", async () => {
    const pdf = classicPdf(TEXT_FREE_FORM_BODIES)
    const inputs = drawsInputs(pdf, [5])
    inputs.form = idleInflate(STM_BOUNDS)
    await expect(draws.execute(inputs as never)).rejects.toThrow(
      "inflate witness is not the stream's bytes",
    )
  }, 120_000)
})
