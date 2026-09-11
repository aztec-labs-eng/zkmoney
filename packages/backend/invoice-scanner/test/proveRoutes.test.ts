import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  DIGEST_PREIMAGE,
  PROOF_JOB_PREIMAGE,
  PROVE_PREIMAGE,
  createInvoiceRouter,
} from "../src/routes/invoiceRouter.js"
import { createProofRunner, type ProofRunner } from "../src/prove/runner.js"
import type { ProofResponse, ProverClient } from "../src/prove/proverClient.js"
import { PgInvoiceStore } from "../src/store/PgInvoiceStore.js"
import { MAILBOX, TENANT, scanned, testPool, truncateAll, withServer } from "./fixtures.js"

const pool = testPool()
const store = new PgInvoiceStore(pool)
const HEADER = CREDENTIAL_HEADERS[0]
const SCAN_QUERY = "subject:invoice after:2025/06/01"

class StubVerifier implements TenantCredentialVerifier {
  readonly kind = "bootstrap-key"
  claims(req: Request): boolean {
    return typeof req.header(HEADER) === "string"
  }
  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const [subject, presented] = (req.header(HEADER) ?? "").split(" ")
    if (presented !== clientDataHash.toString("hex")) throw new Error("signature mismatch")
    return { subject }
  }
}

const credential = (subject: string, preimage: string) =>
  `${subject} ${createHash("sha256").update(preimage).digest("hex")}`

const hex = (n: bigint) => `0x${n.toString(16)}`

const proofResponse = (): ProofResponse => ({
  now: 1_760_000_000,
  proof: ["0x01"],
  publicInputFields: ["0x02"],
  publicInputs: {
    now: hex(1_760_000_000n),
    payeeDomainHash: "0x0a",
    amount: hex(74_400n),
    currency: hex(0x474250n),
    reference: "0x0b",
    nullifier: "0x0c",
    signerKeyHash: "0x0d",
    ibanHash: "0x0e",
  },
})

function proofRunner(prover: ProverClient): ProofRunner {
  return createProofRunner({
    store,
    messages: {
      async getRawMessage(id) {
        return { id, threadId: null, labelIds: [], raw: Buffer.from("From: a@b\r\n\r\nbody") }
      },
    },
    mail: {
      async repairGatewayBodyHash(raw) {
        return { raw, outcome: { attempted: false, applied: null } }
      },
    },
    prover,
    report: () => {},
  })
}

function appWith(prover?: ProofRunner) {
  const app = express()
  app.use(express.json())
  app.use(
    "/tenants",
    createInvoiceRouter({
      store,
      query: SCAN_QUERY,
      gate: { testMode: false, verifiers: [new StubVerifier()], tenants: store },
      prover,
    }),
  )
  return app
}

const proveHeaders = (messageId: string) => ({
  [HEADER]: credential(TENANT, PROVE_PREIMAGE(TENANT, messageId)),
})

beforeEach(async () => {
  await truncateAll(pool)
  await store.upsertTenant({ id: TENANT, mailbox: MAILBOX })
  await store.upsertScanned(TENANT, scanned())
})

afterAll(async () => {
  await pool.end()
})

describe("POST /invoices/:messageId/prove", () => {
  it("refuses a credential minted for a different endpoint", async () => {
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE(TENANT)) },
      })
      expect(res.status).toBe(401)
    })
  })

  it("refuses a credential minted to prove a different invoice", async () => {
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-other"),
      })
      expect(res.status).toBe(401)
    })
  })

  it("queues the proof and answers without waiting for it", async () => {
    let release: (() => void) | null = null
    const held = new Promise<void>((r) => (release = r))
    const runner = proofRunner({
      prove: async () => {
        await held
        return proofResponse()
      },
    })

    await withServer(appWith(runner), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      })
      expect(res.status).toBe(202)
      const { queued, job } = await res.json()
      expect(queued).toBe(true)
      expect(job).toMatchObject({ messageId: "msg-1", proven: null })
      expect(["queued", "proving"]).toContain(job.state)

      // A second click while the first is still proving joins it.
      const again = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      })
      expect(again.status).toBe(202)
      const second = await again.json()
      expect(second.queued).toBe(false)
      expect(second.job.jobId).toBe(job.jobId)

      release!()
      await runner.idle()

      const done = await fetch(`${base}/tenants/${TENANT}/proofs/${job.jobId}`, {
        headers: { [HEADER]: credential(TENANT, PROOF_JOB_PREIMAGE(TENANT, job.jobId)) },
      })
      expect(done.status).toBe(200)
      expect((await done.json()).job).toMatchObject({
        state: "proven",
        proven: { amountMinor: "74400", currency: "GBP" },
      })
    })
  })

  it("reports an invoice it has no row for", async () => {
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/ghost/prove`, {
        method: "POST",
        headers: proveHeaders("ghost"),
      })
      expect(res.status).toBe(404)
    })
  })

  it("answers 503 while no prover is wired, rather than queueing into nothing", async () => {
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      })
      expect(res.status).toBe(503)
    })
  })
})

describe("GET /proofs/:jobId", () => {
  it("reports a job that failed, and why", async () => {
    const runner = proofRunner({
      prove: async () => {
        throw new Error("the prover fell over")
      },
    })
    await withServer(appWith(runner), async (base) => {
      const queued = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      }).then((r) => r.json())
      await runner.idle()

      const jobId = queued.job.jobId
      const res = await fetch(`${base}/tenants/${TENANT}/proofs/${jobId}`, {
        headers: { [HEADER]: credential(TENANT, PROOF_JOB_PREIMAGE(TENANT, jobId)) },
      })
      const { job } = await res.json()
      expect(job).toMatchObject({ state: "failed", proven: null })
      expect(job.error).toContain("fell over")
    })
  })

  it("does not hand one business a job id belonging to another", async () => {
    await store.upsertTenant({ id: "other", mailbox: "ap@other.example" })
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const queued = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      }).then((r) => r.json())
      await runner.idle()

      const jobId = queued.job.jobId
      const res = await fetch(`${base}/tenants/other/proofs/${jobId}`, {
        headers: { [HEADER]: credential("other", PROOF_JOB_PREIMAGE("other", jobId)) },
      })
      expect(res.status).toBe(404)
    })
  })

  it("reports an unknown job", async () => {
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/proofs/nope`, {
        headers: { [HEADER]: credential(TENANT, PROOF_JOB_PREIMAGE(TENANT, "nope")) },
      })
      expect(res.status).toBe(404)
    })
  })
})

describe("the digest", () => {
  it("carries each row's proof state, beside the total it is about", async () => {
    const runner = proofRunner({ prove: async () => proofResponse() })
    await withServer(appWith(runner), async (base) => {
      const before = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE(TENANT)) },
      }).then((r) => r.json())
      expect(before.invoices[0].proof).toBeNull()
      expect(before.invoices[0].amount.proven).toBeNull()

      await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/prove`, {
        method: "POST",
        headers: proveHeaders("msg-1"),
      })
      await runner.idle()

      const after = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE(TENANT)) },
      }).then((r) => r.json())
      expect(after.invoices[0].proof).toMatchObject({ state: "proven", error: null })
      expect(after.invoices[0].amount.proven).toMatchObject({ value: "744.00", currency: "GBP" })
      // Proven is not paid, and the digest keeps the two apart.
      expect(after.invoices[0].payment.state).toBe("unpaid")
      expect(after.totals.proven).toEqual([{ currency: "GBP", total: "744.00", count: 1 }])
    })
  })
})
