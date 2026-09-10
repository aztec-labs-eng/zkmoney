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
import { CLAIM_FIELDS } from "../src/prove/tree/constants"

const ROOT = fileURLToPath(new URL("../../contracts/circuits/", import.meta.url))
const circuits = Object.keys(CIRCUITS) as Circuit[]

/** The leaves alone. The payout circuit answers a different question and has its own shape. */
const leaves = Object.keys(TREE_CIRCUITS) as TreeCircuit[]

const where = (c: Circuit, relative: string) => `${ROOT}${CIRCUITS[c].dir}/${relative}`

const archived = (c: Circuit) =>
  JSON.parse(gunzipSync(readFileSync(where(c, CIRCUITS[c].archived))).toString("utf8"))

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
      // Paths are absolute from the machine that compiled. One compiled elsewhere resolves nothing,
      // and a guard that silently checks nothing is the hole this closes, so it says so instead.
      const local = files.filter((f) => f.path.includes("/circuits/") && existsSync(f.path))
      expect(
        local.length,
        `${c}: no file_map path resolves here, so nothing was checked`,
      ).toBeGreaterThan(0)

      const stale = local
        .filter((f) => readFileSync(f.path, "utf8") !== f.source)
        .map((f) => f.path.slice(f.path.indexOf("/circuits/")))
      expect(stale, `${c} was packed from older sources — run pnpm build:circuits`).toEqual([])
    }
  })
})
