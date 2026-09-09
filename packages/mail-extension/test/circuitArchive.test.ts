/**
 * The committed circuits against the ones on this machine.
 *
 * The archive is what a checkout without a matching nargo builds from, so it is the circuit most
 * people will prove against. A recompile that was not packed leaves it describing an older tree,
 * and nothing downstream would say so: a proof would be produced, verify, and be about the wrong
 * constraints. `pnpm build:circuits` compiles and packs together; this is what notices when
 * something else did not.
 */

import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import { TREE_CIRCUITS, type TreeCircuit } from "../circuitSource"
import { CLAIM_FIELDS } from "../src/prove/tree/constants"

const TREE = fileURLToPath(new URL("../../contracts/circuits/invoiceTree/", import.meta.url))
const circuits = Object.keys(TREE_CIRCUITS) as TreeCircuit[]

const archived = (c: TreeCircuit) =>
  JSON.parse(gunzipSync(readFileSync(`${TREE}${TREE_CIRCUITS[c].archived}`)).toString("utf8"))

describe("the committed circuits", () => {
  it("are all there", () => {
    for (const c of circuits) expect(existsSync(`${TREE}${TREE_CIRCUITS[c].archived}`)).toBe(true)
  })

  it("came out of one compiler", () => {
    const versions = new Set(circuits.map((c) => archived(c).noir_version as string))
    expect([...versions]).toHaveLength(1)
  })

  it("publish the claim this package mirrors", () => {
    // The drift that cost a day: HALO_FWD and the claim width moved in the circuit and not here,
    // and every leaf witness was refused before proving started.
    for (const c of ["leaf", "leafFinal", "node"] as TreeCircuit[]) {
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

  it("read the payout destination off the tree, never off the prover", () => {
    // The destination used to arrive as a root parameter, which made "the escrow paid the account
    // the invoice named" mean "the account the prover named". It now reaches the root only inside
    // the folded claim, so a parameter reappearing here is that hole reopening.
    const root = archived("root")
    const parameters = (root.abi?.parameters ?? []).map((p: { name: string }) => p.name)
    expect(parameters).toEqual(["now", "tree", "tree_proof", "dkim_witness", "candidates"])

    const published = (root.abi?.return_type?.abi_type?.fields ?? []).map(
      (f: { name: string }) => f.name,
    )
    expect(published).toEqual([
      "payee_domain_hash",
      "amount",
      "currency",
      "reference",
      "nullifier",
      "signer_key_hash",
      "iban_hash",
    ])
  })

  it("match what nargo last compiled, where a compiled copy exists", () => {
    for (const c of circuits) {
      const compiled = `${TREE}${TREE_CIRCUITS[c].compiled}`
      if (!existsSync(compiled)) continue
      const fresh = JSON.parse(readFileSync(compiled, "utf8"))
      expect(archived(c).hash, `${c} was recompiled without being packed`).toBe(fresh.hash)
    }
  })
})
