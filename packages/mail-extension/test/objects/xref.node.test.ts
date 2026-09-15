/** Execute the cross-reference leaf over synthetic bytes, including valid Merkle witnesses. */
import { Noir } from "@aztec/noir-noir_js"
import { beforeAll, describe, expect, it } from "vitest"
import { readArtifact } from "../tree/nodePort"
import { BlockTree, type RegionInputs } from "../../src/prove/objects/blocks"
import { planObjects, type ObjectsPlan } from "../../src/prove/objects/plan"
import { toField } from "../../src/prove/tree/field"
import {
  classicPdf,
  contentStream,
  incrementalPdf,
  TWO_PAGE_BODIES,
  xrefStreamPdf,
} from "./fixtures"

const circuits = new Map<string, Noir>()
beforeAll(() => {
  for (const c of ["objectsXref", "objectsOpen", "objectsVisit"])
    circuits.set(c, new Noir(readArtifact(c as never)))
})

const execute = (circuit: string, inputs: Record<string, unknown>) =>
  circuits.get(circuit)!.execute({ ...inputs, keys_commit: toField(7) } as never)

/** Every leaf up to the last visit holds to the planner's states. */
async function executeThrough(plan: ObjectsPlan, until: string): Promise<void> {
  for (const leaf of plan.leaves.slice(1)) {
    if (!circuits.has(leaf.circuit)) break
    const { returnValue } = await execute(leaf.circuit, leaf.inputs)
    const step = returnValue as { state_in: string; state_out: string }
    expect(BigInt(step.state_in), `${leaf.circuit} state_in`).toBe(leaf.stateIn)
    expect(BigInt(step.state_out), `${leaf.circuit} state_out`).toBe(leaf.stateOut)
    if (leaf.circuit === until) break
  }
}

const updates = new Map<number, string | Uint8Array>([
  [7, contentStream("BT /F1 12 Tf (Total GBP 150.00) Tj ET")],
  [4, "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>"],
])

describe("the cross-reference leaf", () => {
  it("authenticates the active offsets in the two-page planner's state", async () => {
    await executeThrough(await planObjects(classicPdf(TWO_PAGE_BODIES)), "objectsOpen")
  }, 120_000)

  it("reads a /Prev chain whose update has subsections above zero and an uncounted Size", async () => {
    await executeThrough(
      await planObjects(incrementalPdf(TWO_PAGE_BODIES, updates, 3)),
      "objectsVisit",
    )
  }, 120_000)

  it.each([false, true])(
    "reads an XRef stream's offsets and members, predictor=%s",
    async (predictor) => {
      await executeThrough(
        await planObjects(xrefStreamPdf(TWO_PAGE_BODIES, [2, 3, 4], predictor)),
        "objectsVisit",
      )
    },
    240_000,
  )

  it("refuses a member read through another pair", async () => {
    const plan = await planObjects(xrefStreamPdf(TWO_PAGE_BODIES, [2, 3, 4]))
    const visit = plan.leaves.find((leaf) => leaf.circuit === "objectsVisit")!
    const inputs = structuredClone(visit.inputs)
    const at = inputs.at as { node: { at: number } }[]
    const pairs = Buffer.from(inputs.stm as number[]).toString("latin1")
    const other = /\d+ \d+ (\d+) /.exec(pairs)!
    at[0]!.node.at = other.index + other[0].length - other[1]!.length - 1
    await expect(execute("objectsVisit", inputs)).rejects.toThrow()
  }, 120_000)

  it.each([
    ["nonzero active generation", "00000 n ", "00001 n ", "nonzero generation"],
    ["wrong trailer size", "/Size 8", "/Size 7", "trailer Size"],
  ] as const)(
    "refuses %s even with valid Merkle paths",
    async (_, before, after, error) => {
      const original = classicPdf(TWO_PAGE_BODIES)
      const plan = await planObjects(original)
      const leaf = plan.leaves.find((leaf) => leaf.circuit === "objectsXref")!
      const bytes = Buffer.from(
        Buffer.from(original).toString("latin1").replace(before, after),
        "latin1",
      )
      expect(bytes.length).toBe(original.length)
      expect(bytes.equals(Buffer.from(original))).toBe(false)
      const tree = new BlockTree(bytes)
      const inputs = structuredClone(leaf.inputs)
      const state = inputs.state as { file_root: string }
      state.file_root = toField(tree.root)
      const regions = inputs.regions as Record<string, RegionInputs>
      for (const [key, region] of Object.entries(regions)) {
        regions[key] = tree.region(region.first * 256, region.blocks.length)
      }
      await expect(execute("objectsXref", inputs)).rejects.toThrow(error)
    },
    120_000,
  )

  it("refuses an older table substituted for the one /Prev names", async () => {
    const plan = await planObjects(incrementalPdf(TWO_PAGE_BODIES, updates))
    const leaf = plan.leaves.find((leaf) => leaf.circuit === "objectsXref")!
    const inputs = structuredClone(leaf.inputs)
    const at = inputs.at as { prev_at: number }
    at.prev_at += 1
    await expect(execute("objectsXref", inputs)).rejects.toThrow("Prev is not where stated")
  }, 120_000)
})
