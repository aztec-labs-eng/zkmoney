/**
 * The objects walk planned over the local corpus, by index only, and with `EXECUTE=1` every leaf run
 * through the compiled circuits and held to the planner's states. The corpus is gitignored and read
 * in place; nothing about a document but its index, its size and what refused it is printed.
 *
 *     pnpm exec tsx test/objects/corpus.ts [corpus directory]
 */

import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { Noir } from "@aztec/noir-noir_js"

import { readArtifact } from "../../src/prove/tree/nodePort"
import { planObjects, type ObjectsPlan } from "../../src/prove/objects/plan"
import { objectsNodes } from "../../src/prove/objects/prove"
import { toField } from "../../src/prove/tree/field"

const dir = process.argv[2] ?? fileURLToPath(new URL("../corpus/invoices", import.meta.url))
const files = readdirSync(dir)
  .filter((f) => f.toLowerCase().endsWith(".pdf"))
  .sort()
const noir = new Map<string, Noir>()

/** The first leaf the circuits refuse, or whose state is not the planner's, or null. */
async function execute(plan: ObjectsPlan): Promise<string | null> {
  for (const [i, leaf] of plan.leaves.entries()) {
    let circuit = noir.get(leaf.circuit)
    if (!circuit) noir.set(leaf.circuit, (circuit = new Noir(readArtifact(leaf.circuit))))
    try {
      const { returnValue } = await circuit.execute({ ...leaf.inputs, keys_commit: toField(0) } as never)
      const step = returnValue as { state_in: string; state_out: string }
      if (BigInt(step.state_in) !== leaf.stateIn || BigInt(step.state_out) !== leaf.stateOut) {
        return `leaf ${i} (${leaf.circuit}) leaves another state`
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      return `leaf ${i} (${leaf.circuit}): ${why.split("\n")[0]}`
    }
  }
  return null
}

for (const [index, file] of files.entries()) {
  const pdf = new Uint8Array(readFileSync(join(dir, file)))
  try {
    const plan = await planObjects(pdf)
    const leaves = plan.leaves.length
    let line =
      `${index}\t${pdf.length} B\tplans: ${plan.nodes} nodes, ${plan.contents.length} pages, ${plan.fonts} fonts, ` +
      `${plan.members} object-stream members; ${leaves} leaves + ${objectsNodes(leaves)} nodes + root`
    if (process.env.EXECUTE) {
      const started = Date.now()
      const refused = await execute(plan)
      line += refused ? `; executes: NO, ${refused}` : `; executes: every leaf, ${Date.now() - started} ms`
    }
    console.log(line)
  } catch (error) {
    console.log(`${index}\t${pdf.length} B\trefused: ${error instanceof Error ? error.message : String(error)}`)
  }
}
