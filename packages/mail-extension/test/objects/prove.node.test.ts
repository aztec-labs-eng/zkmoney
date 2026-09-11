/**
 * The demo PDF through the whole pipeline in Node: the body leaves with the base64 leaf's window,
 * the inflate proof, the page leaves folded to roots, and the objects walk folded to its root. Then
 * the escrow's `join_attachment`, executed through the `attachment_join` harness over what those
 * proofs publish, as `deposit.node.test.ts` runs `finalize`.
 *
 *     cd packages/contracts/circuits/invoiceTree/attachment_join && nargo compile
 */

import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { Noir } from "@aztec/noir-noir_js"
import { verifyMessage, type Canonicalization } from "@obsidion/mail-core"
import { canonicaliseBody } from "@obsidion/mail-core/node"
import { describe, expect, it } from "vitest"

import { createNodePort } from "../tree/nodePort"
import { attachedMessage } from "../e2e/message"
import { attachmentProofs, objectsSeams } from "../../src/prove/attachment"
import { PAGE_LEAF_FIELDS } from "../../src/prove/page/constants"
import { proveInvoice } from "../../src/prove/pipeline"
import { CAND_CHAIN_SEED } from "../../src/prove/tree/constants"
import { toField } from "../../src/prove/tree/field"
import type { CircuitId, ProvingPort } from "../../src/prove/tree/port"
import { MAX_PAGE_ROOTS } from "../../src/prove/tree/witness"

const HARNESS = fileURLToPath(
  new URL("../../../contracts/circuits/invoiceTree/attachment_join/target/attachment_join.json", import.meta.url),
)

function headerBlock(raw: Uint8Array): string {
  const text = Buffer.from(raw).toString("latin1")
  const split = /\r?\n\r?\n/.exec(text)
  return split ? text.slice(0, split.index) : text
}

/** The port, noting every proof it makes. */
function timed(port: ProvingPort, notes: { circuit: CircuitId; executeMs: number; proveMs: number }[]) {
  return {
    ...port,
    async prove(circuit: CircuitId, inputs: Record<string, unknown>) {
      const proof = await port.prove(circuit, inputs)
      notes.push({ circuit, executeMs: proof.executeMs, proveMs: proof.proveMs })
      return proof
    },
  } satisfies ProvingPort
}

describe("the demo PDF through the pipeline", () => {
  it("proves every lane, and the escrow's join accepts them", async () => {
    const message = attachedMessage()
    const verification = await verifyMessage(message.raw, { lookupKey: message.lookupKey! })
    const winner = verification.signatures.find((s) => s.outcome === verification.outcome)
    const mode = (winner?.tags?.canonicalization?.split("/")[1] ?? "simple") as Canonicalization
    const body = new Uint8Array(canonicaliseBody(verification.signedBody!, mode))

    const notes: { circuit: CircuitId; executeMs: number; proveMs: number }[] = []
    const port = await createNodePort()
    const started = Date.now()
    try {
      const proof = await proveInvoice(body, headerBlock(message.raw), timed(port, notes))
      const wall = Date.now() - started
      const attachment = proof.attachment!
      const refusal = (lane: { proved: boolean; refusal?: string }) => lane.refusal ?? ""
      expect(attachment.stream.proved, refusal(attachment.stream as never)).toBe(true)
      expect(attachment.pages.proved, refusal(attachment.pages as never)).toBe(true)
      expect(attachment.objects.proved, refusal(attachment.objects as never)).toBe(true)
      if (!attachment.pages.proved || !attachment.objects.proved) return
      expect(attachment.objects.proof.open).toEqual([])
      expect(objectsSeams(attachment.objects.proof, attachment.pages.proof)).toEqual([])
      const lanes = attachmentProofs(attachment)
      expect(lanes).not.toBeNull()

      const window = proof.leaves.find((leaf) => leaf.claim.decodedLen !== 0)!.claim
      const roots = lanes!.roots.map((root) => root.publicInputs)
      while (roots.length < MAX_PAGE_ROOTS) roots.push(new Array<string>(PAGE_LEAF_FIELDS).fill(toField(0)))
      const harness = new Noir(JSON.parse(readFileSync(HARNESS, "utf8")))
      const { returnValue } = await harness.execute({
        inflate: lanes!.inflate.publicInputs,
        roots,
        root_count: lanes!.roots.length,
        objects: lanes!.objects.publicInputs,
        decoded_commit: window.decodedCommit,
        decoded_offset: window.decodedOffset,
        decoded_len: window.decodedLen,
        seed: toField(CAND_CHAIN_SEED),
      } as never)
      const [, count, max] = returnValue as [string, string, string]
      expect(Number(count)).toBeGreaterThan(0)

      const by = new Map<CircuitId, { n: number; ms: number }>()
      for (const note of notes) {
        const seen = by.get(note.circuit) ?? { n: 0, ms: 0 }
        by.set(note.circuit, { n: seen.n + 1, ms: seen.ms + note.executeMs + note.proveMs })
      }
      console.log(
        `demo: ${notes.length} proofs in ${(wall / 1000).toFixed(1)} s; ` +
          [...by].map(([c, v]) => `${c} ${v.n} (${(v.ms / 1000).toFixed(1)} s)`).join(", ") +
          `; join: ${Number(count)} figure(s), largest ${BigInt(max)}`,
      )
    } finally {
      await port.dispose()
    }
  }, 3_600_000)
})
