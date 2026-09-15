/**
 * The committed circuits against the ones on this machine.
 *
 * The archive is what a checkout without a matching nargo builds from, so it is the circuit most
 * people will prove against. A recompile that was not packed leaves it describing older leaves,
 * and nothing downstream would say so: a proof would be produced, verify, and be about the wrong
 * constraints. `pnpm build:circuits` compiles and packs together; this is what notices when
 * something else did not.
 */

import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import {
  CIRCUITS,
  type Circuit,
  readCircuit,
  TREE_CIRCUITS,
  type TreeCircuit,
} from "../circuitSource"
import { INFLATE_CLAIM_FIELDS } from "../src/prove/inflate/claim"
import { LINK_BOUNDS } from "../src/prove/inflate/chain"
import { PAGE_LEAF_FIELDS } from "../src/prove/page/constants"
import { CLAIM_FIELDS, LEAF_PROOF_SIZE, VKEY_SIZE } from "../src/prove/tree/constants"
import { BOUND_CIRCUITS, BOUND_FIELDS } from "../src/prove/tree/bound"
import {
  CMAP_BOUNDS,
  DRAWS,
  FILE_MAX,
  STEP_FIELDS,
  STM_BOUNDS,
  VISITS,
  XS_BOUNDS,
} from "../src/prove/objects/constants"
import { BOUND_OBJECTS_CLAIM_FIELDS } from "../src/prove/tree/witness"
import { assertCircuitSourcesCurrent } from "./circuitArchiveSources"

const ROOT = fileURLToPath(new URL("../../contracts/circuits/", import.meta.url))
const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url))
const circuits = Object.keys(CIRCUITS) as Circuit[]

/** The leaves alone. The payout circuit answers a different question and has its own shape. */
const leaves = Object.keys(TREE_CIRCUITS) as TreeCircuit[]

const where = (c: Circuit, relative: string) => `${ROOT}${CIRCUITS[c].dir}/${relative}`

const archived = (c: Circuit) =>
  JSON.parse(gunzipSync(readFileSync(where(c, CIRCUITS[c].archived))).toString("utf8"))

interface AbiType {
  kind: string
  length?: number
  type?: AbiType
  /** `struct` names each field; `tuple` lists its members bare, under the same key. */
  fields?: { name: string; type: AbiType }[]
}

/** Fields a value of this type flattens to, which is how many public inputs a return of it is. */
function flatWidth(t: AbiType): number {
  switch (t.kind) {
    case "field":
    case "integer":
    case "boolean":
      return 1
    case "array":
      return t.length! * flatWidth(t.type!)
    case "struct":
      return t.fields!.reduce((n, f) => n + flatWidth(f.type), 0)
    case "tuple":
      return (t.fields as unknown as AbiType[]).reduce((n, m) => n + flatWidth(m), 0)
    default:
      throw new Error(`unsupported ABI kind ${t.kind}`)
  }
}

function field(t: AbiType, name: string): AbiType {
  const found = t.fields?.find((f) => f.name === name)
  if (!found) throw new Error(`struct has no field ${name}`)
  return found.type
}

/**
 * A `u32` global of a Noir source, read off the text. Only literals and sums and products of other
 * globals read the same way are understood, which is all the escrow's widths are.
 */
function noirGlobal(source: string, name: string): number {
  const found = source.match(new RegExp(`global ${name}: u32 = ([^;]+);`))
  if (!found) throw new Error(`${name} is no longer declared`)
  const expression = found[1]!.replace(/[A-Z_][A-Z0-9_]*/g, (other) =>
    String(noirGlobal(source, other)),
  )
  if (!/^[\d\s+*()]+$/.test(expression)) throw new Error(`${name} = ${found[1]} is not arithmetic`)
  return Number(new Function(`return ${expression}`)())
}

describe("the committed circuits", () => {
  it("are all there", () => {
    for (const c of circuits) expect(existsSync(where(c, CIRCUITS[c].archived))).toBe(true)
  })

  it("came out of one compiler", () => {
    const versions = new Set(circuits.map((c) => archived(c).noir_version as string))
    expect([...versions]).toHaveLength(1)
  })

  it("publish the claim this package mirrors", () => {
    // Leaves only: `payoutAttest` publishes a payout attestation, not a range claim.
    // The drift that cost a day: HALO_FWD and the claim width moved in the circuit and not here,
    // and every leaf witness was refused before proving started.
    for (const c of leaves) {
      const fields = archived(c).abi?.return_type?.abi_type?.fields
      expect(fields, `${c} returns a struct`).toBeDefined()
      const flat = fields.reduce(
        (n: number, f: { type: { kind: string; length?: number; fields?: unknown[] } }) =>
          n +
          (f.type.kind === "array"
            ? f.type.length!
            : f.type.kind === "struct"
            ? f.type.fields!.length
            : 1),
        0,
      )
      expect(flat, `${c} claim width`).toBe(CLAIM_FIELDS)
    }
  })

  it("take their bytes from one witness and nothing else", () => {
    // Leaves only, for the same reason: the payout circuit takes the bytes Bridge signed, a key,
    // an intent and an account.
    // A leaf's only source of bytes is its window. A second byte-shaped parameter would be bytes
    // the escrow's seam rules never check, which is how a chunk comes to read what the body does
    // not contain.
    for (const c of leaves) {
      const parameters = (archived(c).abi?.parameters ?? []).map((p: { name: string }) => p.name)
      expect(parameters, `${c} parameters`).toEqual(["witness"])
    }
  })

  it("binds the complete PDF body through one shared recursive claim", () => {
    for (const c of BOUND_CIRCUITS) {
      const abi = archived(c).abi as {
        parameters: { name: string; type: AbiType }[]
        return_type: { abi_type: AbiType }
      }
      expect(flatWidth(abi.return_type.abi_type), `${c} public inputs`).toBe(BOUND_FIELDS)
      if (c === "bodyNode") {
        expect(abi.parameters.map((p) => p.name)).toEqual([
          "left",
          "left_proof",
          "left_is_node",
          "right",
          "right_proof",
          "right_is_node",
          "keys",
        ])
        expect(flatWidth(abi.parameters[0]!.type)).toBe(BOUND_FIELDS)
        expect(flatWidth(abi.parameters[3]!.type)).toBe(BOUND_FIELDS)
      } else {
        expect(abi.parameters.map((p) => p.name)).toEqual(["witness", "binding"])
        expect(field(abi.parameters[0]!.type, "window").length, `${c} byte window`).toBe(5440)
      }
    }
  })

  it("hold the inflate link witness at the bounds this package pads to", () => {
    // The drift this closes: `P_MAX` moved to 24,576 in the bin and the mirror stayed at 16,384, so
    // every witness was padded to a shape the circuit refused. `LINK_BYTES` is a loop bound with no
    // array of its own; the fixture in `test/inflate` is what holds it.
    const abi = archived("inflate").abi as {
      parameters: { name: string; type: AbiType }[]
      return_type: { abi_type: AbiType }
    }
    expect(abi.parameters.map((p) => p.name)).toEqual([
      "witness",
      "span",
      "has_prev",
      "prev",
      "prev_proof",
      "link_vk",
    ])
    const witness = abi.parameters[0]!.type
    const blocks = field(witness, "blocks")
    const { bytes: _bytes, ...arrays } = LINK_BOUNDS
    expect({
      compressed: field(witness, "c").length,
      plaintext: field(witness, "p").length,
      tokens: field(witness, "tok_sym").length,
      blocks: blocks.length,
      codeLengthTokens: field(blocks.type!, "cl_sym").length,
    }).toEqual(arrays)
    expect(field(witness, "tok_dist_sym").length).toBe(LINK_BOUNDS.tokens)
    expect(field(witness, "tok_block").length).toBe(LINK_BOUNDS.tokens)
    expect(flatWidth(abi.parameters[3]!.type)).toBe(INFLATE_CLAIM_FIELDS)
    expect(abi.parameters[4]!.type.length).toBe(LEAF_PROOF_SIZE)
    expect(abi.parameters[5]!.type.length).toBe(VKEY_SIZE)
    expect(flatWidth(abi.return_type.abi_type)).toBe(INFLATE_CLAIM_FIELDS)
  })

  it("publish the widths the escrow's attachment reader unpacks", () => {
    // `invoice_escrow::attachment` and `invoice_page` read each lane's public inputs by position,
    // so a lane whose return flattens to another width verifies a proof about different numbers.
    const escrow = readFileSync(`${ROOT}invoiceTree/libs/escrow/src/attachment.nr`, "utf8")
    const page = readFileSync(`${ROOT}invoiceTree/libs/page/src/lib.nr`, "utf8")
    expect(noirGlobal(escrow, "INFLATE_CLAIM_FIELDS")).toBe(INFLATE_CLAIM_FIELDS)
    expect(noirGlobal(page, "PAGE_CLAIM_FIELDS")).toBe(PAGE_LEAF_FIELDS)
    const width = (c: Circuit) => flatWidth(archived(c).abi.return_type.abi_type)
    expect(width("inflate")).toBe(noirGlobal(escrow, "INFLATE_CLAIM_FIELDS"))
    // A leaf and a node publish one shape, which is what lets a node take either as a child and
    // the escrow take either as a root.
    expect(width("pageFigures")).toBe(PAGE_LEAF_FIELDS)
    expect(width("pageNode")).toBe(PAGE_LEAF_FIELDS)
    const nodeAbi = archived("pageNode").abi as { parameters: { name: string }[] }
    expect(nodeAbi.parameters.map((p) => p.name)).toEqual([
      "left",
      "left_proof",
      "left_is_node",
      "right",
      "right_proof",
      "right_is_node",
      "page_vk",
      "node_vk",
    ])
  })

  it("hold the objects walk at the bounds this package plans to", () => {
    type Abi = { parameters: { name: string; type: AbiType }[]; return_type: { abi_type: AbiType } }
    const abi = (c: Circuit) => archived(c).abi as Abi
    const param = (c: Circuit, name: string) => {
      const found = abi(c).parameters.find((p) => p.name === name)
      if (!found) throw new Error(`${c} takes no ${name}`)
      return found.type
    }
    const inflateBounds = (w: AbiType) => ({
      compressed: field(w, "c").length,
      plaintext: field(w, "p").length,
      tokens: field(w, "tok_sym").length,
      blocks: field(w, "blocks").length,
      codeLengthTokens: field(field(w, "blocks").type!, "cl_sym").length,
    })
    // Every step publishes one shape, so a node takes a leaf or a node as a child alike; the root
    // publishes the escrow's `ObjectsClaim`.
    const steps = [
      "objectsFile",
      "objectsXref",
      "objectsOpen",
      "objectsVisit",
      "objectsDraws",
      "objectsFont",
      "objectsNode",
    ] as const
    for (const c of steps) {
      expect(flatWidth(abi(c).return_type.abi_type), `${c} step width`).toBe(STEP_FIELDS)
    }
    expect(flatWidth(abi("objects").return_type.abi_type)).toBe(BOUND_OBJECTS_CLAIM_FIELDS)
    expect(param("objectsFile", "bytes").length).toBe(FILE_MAX)
    expect(param("objectsVisit", "at").length).toBe(VISITS)
    expect(param("objectsDraws", "at").length).toBe(DRAWS)
    expect(inflateBounds(param("objectsXref", "xs"))).toEqual(XS_BOUNDS)
    expect(inflateBounds(param("objectsOpen", "stm"))).toEqual(STM_BOUNDS)
    expect(inflateBounds(param("objectsFont", "cmap"))).toEqual(CMAP_BOUNDS)
    expect(abi("objects").parameters.map((p) => p.name)).toEqual([
      "left",
      "left_proof",
      "left_vk",
      "right",
      "right_proof",
      "right_vk",
      "last",
    ])
  })

  it.each(circuits)("%s agrees with the production artifact loader", (c) => {
    // The loader compares bytecode, the full ABI and compiler identity when both copies exist.
    // Artifact.hash is untrusted metadata: retaining it must not hide a different executable.
    const loaded = readCircuit(ROOT, c)
    expect(loaded, `${c} has no artifact`).not.toBeNull()
    expect(loaded!.from).toBe(existsSync(where(c, CIRCUITS[c].compiled)) ? "compiled" : "archived")
  })

  /**
   * The check above cannot catch the case that actually bit: BOTH the archive and the compiled copy
   * stale, agreeing with each other about a circuit the sources no longer describe. Then the guard
   * passes, `dist` unpacks the archive, and the browser proves constraints nobody wrote — which is
   * how a leaf came to report six chunks for a body the planner had split into five.
   *
   * Nothing about the compiled pair can see that. The artifact can: nargo embeds the source of every
   * file it compiled in `file_map`, so the archive carries its own inputs and they can be held
   * against the working tree without compiling anything.
   */
  it.each(circuits)("%s was compiled from the sources in this checkout", (c) => {
    assertCircuitSourcesCurrent(archived(c).file_map, REPOSITORY_ROOT)
  })
})
