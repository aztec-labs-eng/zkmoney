/** Execute the shipped visit circuit over referenced resources and adversarial witness hints. */
import { Noir } from "@aztec/noir-noir_js"
import { beforeAll, describe, expect, it } from "vitest"
import { readArtifact, createNodePort } from "../tree/nodePort"
import { INVOICE_LINES } from "../e2e/invoice"
import { pdfInvoice } from "../e2e/pdf"
import { planObjects } from "../../src/prove/objects/plan"
import { proveObjects } from "../../src/prove/objects/prove"
import { BlockTree, idleRegion } from "../../src/prove/objects/blocks"
import { PENDING_RESOURCE, REGION_BLOCKS, STM_BOUNDS, VISITS } from "../../src/prove/objects/constants"
import { emptyState, stateInputs } from "../../src/prove/objects/state"
import { toField } from "../../src/prove/tree/field"

let circuit: Noir
beforeAll(() => { circuit = new Noir(readArtifact("objectsVisit")) })

const pdf = (inheritResources = false) => pdfInvoice(INVOICE_LINES, 0, {
  resourceValue: "6 0 R", inheritResources, objects: ["<</Font<</F1 4 0 R>>>>"],
})
const execute = (inputs: Record<string, unknown>) => circuit.execute({ ...inputs, keys_commit: toField(7) } as never)

describe("the resource-reference visit", () => {
  it.each([false, true])("executes the planner's exact state transition, inherited=%s", async (inherited) => {
    const plan = await planObjects(pdf(inherited))
    for (const leaf of plan.leaves.filter((leaf) => leaf.circuit === "objectsVisit")) {
      const { returnValue } = await execute(leaf.inputs)
      const step = returnValue as { state_in: string; state_out: string }
      expect(BigInt(step.state_in)).toBe(leaf.stateIn)
      expect(BigInt(step.state_out)).toBe(leaf.stateOut)
    }
  }, 120_000)

  it("carries a required resource read across two visit leaves", async () => {
    // Four page-tree nodes fill the first visit. Equal-width reference changes preserve xref offsets.
    const bytes = pdfInvoice(INVOICE_LINES, 0, {
      resourceValue: "6 0 R", objects: [
        "<</Font<</F1 4 0 R>>>>",
        "<</Type/Pages/Parent 2 0 R/Kids[8 0 R]/Count 1>>",
        "<</Type/Pages/Parent 7 0 R/Kids[3 0 R]/Count 1>>",
      ],
    })
    const nested = Buffer.from(Buffer.from(bytes).toString("latin1")
      .replace("/Kids[3 0 R]", "/Kids[7 0 R]")
      .replace("/Type/Page/Parent 2 0 R", "/Type/Page/Parent 8 0 R"), "latin1")
    const plan = await planObjects(nested)
    const visits = plan.leaves.filter((leaf) => leaf.circuit === "objectsVisit")
    expect(visits).toHaveLength(2)
    const state = visits[1]!.inputs.state as { pending: number[]; sp: number }
    expect(state.sp).toBe(1)
    expect(state.pending[0]).toBe(PENDING_RESOURCE + 6)
    for (const leaf of visits) {
      const { returnValue } = await execute(leaf.inputs)
      const step = returnValue as { state_in: string; state_out: string }
      expect(BigInt(step.state_in)).toBe(leaf.stateIn)
      expect(BigInt(step.state_out)).toBe(leaf.stateOut)
    }
  }, 120_000)

  it("refuses another object substituted for the resource dictionary", async () => {
    const plan = await planObjects(pdf())
    const visit = structuredClone(plan.leaves.find((leaf) => leaf.circuit === "objectsVisit")!.inputs)
    const at = visit.at as { node: unknown }[]
    const regions = visit.regions as unknown[]
    at[2]!.node = at[1]!.node
    regions[2] = regions[1]
    await expect(execute(visit)).rejects.toThrow()
  }, 120_000)

  it("refuses resource bytes whose block proof belongs to another file", async () => {
    const plan = await planObjects(pdf())
    const visit = structuredClone(plan.leaves.find((leaf) => leaf.circuit === "objectsVisit")!.inputs)
    const regions = visit.regions as { node: { blocks: number[][] } }[]
    regions[2]!.node.blocks[0]![0] ^= 1
    await expect(execute(visit)).rejects.toThrow("block is not the file's")
  }, 120_000)

  it("refuses patterns inside a correctly authenticated resource object", async () => {
    const bytes = pdfInvoice(INVOICE_LINES, 0, {
      resourceValue: "6 0 R", objects: ["<</Font<</F1 4 0 R>>/Pattern<</P0 7 0 R>>>>"],
    })
    const tree = new BlockTree(bytes)
    const state = emptyState()
    state.fileRoot = tree.root
    state.fileLen = bytes.length
    state.pending = [{ num: PENDING_RESOURCE + 6, res: false }]
    const offset = Buffer.from(bytes).indexOf("6 0 obj")
    const at = Array.from({ length: VISITS }, (_, i) => ({
      live: i === 0, node: { in_objstm: false, at: i === 0 ? offset : 0 }, stream_at: 0, content_commit: toField(0),
    }))
    const regions = Array.from({ length: VISITS }, (_, i) => ({
      node: i === 0 ? tree.region(offset - 1, REGION_BLOCKS.node) : idleRegion(REGION_BLOCKS.node),
      head: idleRegion(REGION_BLOCKS.streamHead), tail: idleRegion(REGION_BLOCKS.streamTail),
    }))
    await expect(execute({ state: stateInputs(state), stm: Array(STM_BOUNDS.plaintext).fill(0), at, regions }))
      .rejects.toThrow("resources name a pattern")
  }, 120_000)

  it("proves and verifies the whole objects walk with a resource reference", async () => {
    const plan = await planObjects(pdf(true))
    const port = await createNodePort({ threads: 16 })
    try {
      const proof = await proveObjects(port, plan)
      expect(proof.open).toEqual([])
      expect(proof.publicInputs.map(BigInt)).toEqual([
        plan.fontsCommit, plan.pagesCommit, plan.fileCommit, BigInt(plan.last.fileLen),
      ])
    } finally {
      await port.dispose()
    }
  }, 900_000)
})
