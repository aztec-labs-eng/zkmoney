/** Execute active-xref authentication over synthetic bytes, including valid Merkle witnesses. */
import { Noir } from "@aztec/noir-noir_js"
import { beforeAll, expect, it } from "vitest"
import { readArtifact } from "../tree/nodePort"
import { BlockTree, type RegionInputs } from "../../src/prove/objects/blocks"
import { planObjects } from "../../src/prove/objects/plan"
import { toField } from "../../src/prove/tree/field"
import { classicPdf, TWO_PAGE_BODIES } from "./fixtures"

let circuit: Noir
beforeAll(() => {
  circuit = new Noir(readArtifact("objectsOpen"))
})

const execute = (inputs: Record<string, unknown>) =>
  circuit.execute({ ...inputs, keys_commit: toField(7) } as never)

it("authenticates the active offsets in the two-page planner's state", async () => {
  const plan = await planObjects(classicPdf(TWO_PAGE_BODIES))
  const leaf = plan.leaves.find((leaf) => leaf.circuit === "objectsOpen")!
  const { returnValue } = await execute(leaf.inputs)
  const step = returnValue as { state_in: string; state_out: string }
  expect(BigInt(step.state_in)).toBe(leaf.stateIn)
  expect(BigInt(step.state_out)).toBe(leaf.stateOut)
}, 120_000)

it.each([
  ["nonzero active generation", "00000 n ", "00001 n ", "nonzero generation"],
  ["wrong trailer size", "/Size 8", "/Size 7", "trailer Size"],
] as const)(
  "refuses %s even with valid Merkle paths",
  async (_, before, after, error) => {
    const original = classicPdf(TWO_PAGE_BODIES)
    const plan = await planObjects(original)
    const leaf = plan.leaves.find((leaf) => leaf.circuit === "objectsOpen")!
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
    await expect(execute(inputs)).rejects.toThrow(error)
  },
  120_000,
)
