/**
 * The attached demo, proved for real through the route: the same leaves and lanes the extension's
 * proving document makes, out of this process. Minutes, and the circuits on disk — `pnpm test:prove`.
 */

import { describe, expect, it } from "vitest"

import createApp from "../app.js"
import { corpusLookup, attached } from "./harness/demo.js"
import { testConfig } from "./harness/config.js"
import { keyedInvoice } from "./harness/keyed.js"
import { withServer } from "./harness/withServer.js"

type Job = {
  id: string
  status: string
  done: number
  total: number
  stage: string | null
  error: string | null
  proof: {
    leaves: { claim: { kind: number }; proofFields: string[] }[]
    keys: Record<string, { fields: string[]; hash: string }>
    timings: {
      circuit: string
      label: string
      executeMs: number
      proveMs: number
      verifyMs: number
    }[]
    totalMs: number
    attachment: {
      stream: { proved: boolean }
      pages: { proved: boolean; proof?: { leafCount: number; open: string[] } }
      objects: {
        proved: boolean
        refusal?: string
        proof?: {
          publicInputs: string[]
          proofFields: string[]
          leafCount: number
          nodeCount: number
          open: string[]
          ms: number
        }
      }
    } | null
  } | null
}

describe("the invoice tree, proved here", () => {
  it(
    "proves the attached demo's leaves and lanes",
    async () => {
      const { app } = createApp(testConfig({ invoiceTimeoutMs: 30 * 60_000 }), {
        lookupKey: corpusLookup(),
      })
      const invoice = await attached()
      const started = Date.now()
      await withServer(app, async (base) => {
        const res = await fetch(`${base}/prove/invoice`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            body: invoice.body,
            headers: invoice.headers,
            bodyHash: invoice.bodyHash,
          }),
        })
        expect(res.status).toBe(202)
        let job = (await res.json()) as Job
        let last = ""
        while (job.status !== "done" && job.status !== "failed") {
          const line = `${job.status} ${job.stage ?? ""} ${job.done}/${job.total}`
          if (line !== last)
            console.log(`  [${((Date.now() - started) / 1000).toFixed(0)}s] ${line}`)
          last = line
          await new Promise((r) => setTimeout(r, 2_000))
          job = (await (await fetch(`${base}/prove/invoice/${job.id}`)).json()) as Job
        }
        const wall = Date.now() - started
        expect(job.error).toBeNull()
        expect(job.status).toBe("done")
        const proof = job.proof!
        for (const step of proof.timings) {
          console.log(
            `  ${step.circuit.padEnd(9)} ${step.label.padEnd(10)} execute ${
              step.executeMs
            }ms prove ${step.proveMs}ms verify ${step.verifyMs}ms`,
          )
        }
        console.log(`  leaves ${proof.totalMs}ms, wall ${wall}ms`)
        expect(proof.leaves.length).toBe(3)
        expect(proof.leaves.every((leaf) => leaf.proofFields.length === 410)).toBe(true)
        expect(Object.keys(proof.keys).sort()).toEqual(["leaf", "leafB64", "leafFinal"])
        expect(proof.attachment?.stream.proved).toBe(true)
        expect(proof.attachment?.pages.proved).toBe(true)
        expect(proof.attachment?.pages.proof?.open).toEqual([])
        const objects = proof.attachment?.objects
        expect(objects?.proved, objects?.refusal).toBe(true)
        expect(objects?.proof?.open).toEqual([])
        expect(objects?.proof?.publicInputs).toHaveLength(2)
        expect(objects?.proof?.proofFields).toHaveLength(410)
        console.log(
          `  objects: ${objects?.proof?.leafCount} leaves, ${objects?.proof?.nodeCount} nodes and the root in ${objects?.proof?.ms}ms`,
        )
      })
    },
    40 * 60_000,
  )

  it(
    "proves a message signed with a 1024-bit key through its final leaf",
    async () => {
      const invoice = await keyedInvoice(1024)
      const { app } = createApp(testConfig({ invoiceTimeoutMs: 30 * 60_000 }), {
        lookupKey: invoice.lookupKey,
      })
      await withServer(app, async (base) => {
        const res = await fetch(`${base}/prove/invoice`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(invoice.request),
        })
        expect(res.status).toBe(202)
        let job = (await res.json()) as Job
        while (job.status !== "done" && job.status !== "failed") {
          await new Promise((r) => setTimeout(r, 2_000))
          job = (await (await fetch(`${base}/prove/invoice/${job.id}`)).json()) as Job
        }
        expect(job.error).toBeNull()
        expect(job.status).toBe("done")
        expect(job.proof!.leaves.every((leaf) => leaf.proofFields.length === 410)).toBe(true)
        expect(Object.keys(job.proof!.keys)).toContain("leafFinal")
      })
    },
    40 * 60_000,
  )
})
