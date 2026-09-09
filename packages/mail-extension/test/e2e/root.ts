/**
 * The last proof, attempted rather than assumed.
 *
 * `invoice_root` verifies the tree's single claim and adds what no leaf can: the RSA signature over
 * the header, the body hash against `bh=`, and the scoring pass whose features are global to the
 * candidate set. Two of those three are placeholders in the circuit today, so the run cannot end
 * with a root proof - and the useful thing a harness can do about that is run it anyway and report
 * which constraint refused, by name, out of the circuit's own mouth.
 *
 * The witness the placeholders read is zeros, built from the compiled ABI so the refusal is a
 * constraint and never an encoding mistake. `dkim_seam::verify_dkim` returns a zero body hash
 * whatever it is handed, so a real DKIM witness would be refused at the same assertion.
 */

import { proveRoot } from "../../src/prove/tree/orchestrate"
import type { ProvingPort } from "../../src/prove/tree/port"
import type { ChildProof } from "../../src/prove/tree/witness"
import { readArtifact } from "../tree/nodePort"

export type RootAttempt =
  | { proved: true; publicInputs: string[] }
  /** The circuit's own assertion text, which names the lane that has to close. */
  | { proved: false; refusal: string }

interface AbiType {
  kind: string
  length?: number
  type?: AbiType
  fields?: { name: string; type: AbiType }[]
}

/** A zero of whatever shape the ABI declares, so every parameter is filled and none is invented. */
function zeroFor(type: AbiType): unknown {
  switch (type.kind) {
    case "field":
    case "integer":
      return "0"
    case "boolean":
      return false
    case "array":
      return Array.from({ length: type.length ?? 0 }, () => zeroFor(type.type!))
    case "struct":
      return Object.fromEntries((type.fields ?? []).map((f) => [f.name, zeroFor(f.type)]))
    default:
      throw new Error(`the root ABI carries an unsupported kind: ${type.kind}`)
  }
}

function parameter(name: string): AbiType {
  const artifact = readArtifact("root") as {
    abi: { parameters: { name: string; type: AbiType }[] }
  }
  const found = artifact.abi.parameters.find((p) => p.name === name)
  if (!found) throw new Error(`the compiled root has no ${name} parameter`)
  return found.type
}

/** The circuit's assertion out of the toolchain's wrapping, or the first line of whatever failed. */
function refusalIn(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return /Assertion failed: (.+?)(?:\n|$)/.exec(message)?.[1]?.trim() ?? message.split("\n")[0]!
}

export async function attemptRoot(
  tree: ChildProof,
  port: ProvingPort,
  now: number,
): Promise<RootAttempt> {
  try {
    const result = await proveRoot(
      tree,
      {
        now,
        dkimWitness: zeroFor(parameter("dkim_witness")),
        candidates: zeroFor(parameter("candidates")) as unknown[],
      },
      port,
    )
    return { proved: true, publicInputs: result.publicInputs }
  } catch (error) {
    return { proved: false, refusal: refusalIn(error) }
  }
}
