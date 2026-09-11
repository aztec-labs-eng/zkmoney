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

import { CIRCUITS, type Circuit, TREE_CIRCUITS, type TreeCircuit } from "../circuitSource"
import { INFLATE_CLAIM_FIELDS } from "../src/prove/inflate/claim"
import { CIRCUIT_BOUNDS } from "../src/prove/inflate/witness"
import { PAGE_LEAF_FIELDS } from "../src/prove/page/constants"
import { CLAIM_FIELDS } from "../src/prove/tree/constants"

const CONTRACTS_ROOT = fileURLToPath(new URL("../../contracts/", import.meta.url))
const ROOT = `${CONTRACTS_ROOT}circuits/`
const circuits = Object.keys(CIRCUITS) as Circuit[]

/** The leaves alone. The payout circuit answers a different question and has its own shape. */
const leaves = Object.keys(TREE_CIRCUITS) as TreeCircuit[]

const where = (c: Circuit, relative: string) => `${ROOT}${CIRCUITS[c].dir}/${relative}`

const archived = (c: Circuit) =>
  JSON.parse(gunzipSync(readFileSync(where(c, CIRCUITS[c].archived))).toString("utf8"))

/** Nargo embeds the compiler machine's absolute paths; inspect this checkout's sources. */
function localSourcePath(archivedPath: string): string | null {
  const projectMarker = "/packages/contracts/"
  const projectIndex = archivedPath.indexOf(projectMarker)
  if (projectIndex >= 0)
    return CONTRACTS_ROOT + archivedPath.slice(projectIndex + projectMarker.length)
  const marker = "/circuits/"
  const index = archivedPath.indexOf(marker)
  return index < 0 ? null : ROOT + archivedPath.slice(index + marker.length)
}

interface AbiType {
  kind: string
  length?: number
  type?: AbiType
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
  it("checks source paths in this checkout even when the compiler used another worktree", () => {
    expect(
      localSourcePath("/another/worktree/packages/contracts/circuits/invoiceTree/leaf/src/main.nr"),
    ).toBe(`${ROOT}invoiceTree/leaf/src/main.nr`)
    expect(
      localSourcePath("/another/worktree/packages/contracts/contracts/libs/zkemail/src/dkim.nr"),
    ).toBe(`${CONTRACTS_ROOT}contracts/libs/zkemail/src/dkim.nr`)
    expect(localSourcePath("/another/toolchain/noir/stdlib/lib.nr")).toBeNull()
  })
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

  it("hold the inflate witness at the bounds this package pads to", () => {
    // The drift this closes: `P_MAX` moved to 24,576 in the bin and the mirror stayed at 16,384, so
    // every witness was padded to a shape the circuit refused.
    const abi = archived("inflate").abi as {
      parameters: { name: string; type: AbiType }[]
      return_type: { abi_type: AbiType }
    }
    expect(abi.parameters.map((p) => p.name)).toEqual(["witness", "span"])
    const witness = abi.parameters[0]!.type
    const blocks = field(witness, "blocks")
    expect({
      compressed: field(witness, "c").length,
      plaintext: field(witness, "p").length,
      tokens: field(witness, "tok_sym").length,
      blocks: blocks.length,
      codeLengthTokens: field(blocks.type!, "cl_sym").length,
    }).toEqual(CIRCUIT_BOUNDS)
    expect(field(witness, "tok_dist_sym").length).toBe(CIRCUIT_BOUNDS.tokens)
    expect(field(witness, "tok_block").length).toBe(CIRCUIT_BOUNDS.tokens)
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

  it("match what nargo last compiled, where a compiled copy exists", () => {
    for (const c of circuits) {
      const compiled = where(c, CIRCUITS[c].compiled)
      if (!existsSync(compiled)) continue
      const fresh = JSON.parse(readFileSync(compiled, "utf8"))
      expect(archived(c).hash, `${c} was recompiled without being packed`).toBe(fresh.hash)
    }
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
  it("were compiled from the sources now on disk", () => {
    for (const c of circuits) {
      const files = Object.values(
        (archived(c).file_map ?? {}) as Record<string, { path: string; source: string }>,
      )
      // Never read the compiler's original absolute path: it may be a different, dirty worktree
      // on this machine, and it cannot exist on a clean CI runner. Missing local files must fail.
      const local = files.flatMap((f) => {
        const path = localSourcePath(f.path)
        return path === null ? [] : [{ ...f, path }]
      })
      expect(
        local.length,
        `${c}: no project sources in file_map, so nothing was checked`,
      ).toBeGreaterThan(0)

      const stale = local
        .filter((f) => !existsSync(f.path) || readFileSync(f.path, "utf8") !== f.source)
        .map((f) => f.path.slice(CONTRACTS_ROOT.length))
      expect(stale, `${c} was packed from older sources — run pnpm build:circuits`).toEqual([])
    }
  })
})
