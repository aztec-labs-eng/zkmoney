import { createHash } from "node:crypto"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { canonicaliseBody } from "../src/mailcore/dkim.js"
import { GmailApiError } from "../src/gmail/errors.js"
import { createProofRunner, type ProofRunnerEvent } from "../src/prove/runner.js"
import { ProveFailure, type ProofResponse, type ProverClient } from "../src/prove/proverClient.js"
import type { RawMessageSource } from "../src/prove/message.js"
import type { MailCoreOps } from "../src/scan/mailCoreOps.js"
import { PgInvoiceStore } from "../src/store/PgInvoiceStore.js"
import { MAILBOX, TENANT, scanned, testPool, truncateAll } from "./fixtures.js"

const pool = testPool()
const store = new PgInvoiceStore(pool)

/** Present in the body and nowhere else, so a search for it finds any place a body was kept. */
const NEEDLE = "ZKMONEY-BODY-NEEDLE-42"
const PROOF_NEEDLE = "0xdeadbeefcafe"

const BODY = `<p>${NEEDLE}</p>\r\n<p>Total due: £744.00</p>\r\n<p>VAT £124.00</p>`

function signedMessage(body: string): Uint8Array {
  const bh = createHash("sha256").update(canonicaliseBody(body, "simple")).digest("base64")
  const headers = [
    "From: billing@harbourfreight.example",
    "Subject: Your invoice is ready",
    `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/simple; d=harbourfreight.example; s=k1; h=from:subject; bh=${bh}; b=AAAA`,
  ].join("\r\n")
  return Buffer.from(`${headers}\r\n\r\n${body}`, "latin1")
}

const hex = (n: bigint) => `0x${n.toString(16)}`

const proofResponse = (): ProofResponse => ({
  now: 1_760_000_000,
  proof: [PROOF_NEEDLE, "0x02"],
  publicInputFields: ["0x03"],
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

/** Gmail, as the runner uses it: one call, answered from memory. */
const messages: RawMessageSource = {
  async getRawMessage(id) {
    return { id, threadId: "thread-1", labelIds: [], raw: signedMessage(BODY) }
  },
}

/** The reference's repair, stubbed: it names the repair and never rewrites the bytes. */
const mail: Pick<MailCoreOps, "repairGatewayBodyHash"> = {
  async repairGatewayBodyHash(raw) {
    return { raw, outcome: { attempted: true, applied: null } }
  },
}

function fakeProver(behaviour: (call: number) => Promise<ProofResponse>): ProverClient & {
  calls: { anchored: boolean }[]
} {
  const calls: { anchored: boolean }[] = []
  return {
    calls,
    async prove({ anchors }) {
      calls.push({ anchored: anchors !== undefined })
      return behaviour(calls.length)
    },
  }
}

function runnerWith(prover: ProverClient, over: { maxAttempts?: number } = {}) {
  const events: ProofRunnerEvent[] = []
  const runner = createProofRunner({
    store,
    messages,
    mail,
    prover,
    report: (e) => events.push(e),
    ...over,
  })
  return { runner, events }
}

beforeEach(async () => {
  await truncateAll(pool)
  await store.upsertTenant({ id: TENANT, mailbox: MAILBOX })
  await store.upsertScanned(TENANT, scanned())
})

afterAll(async () => {
  await pool.end()
})

describe("the state machine", () => {
  it("runs a job queued -> proving -> proven and records the total the proof published", async () => {
    const { runner, events } = runnerWith(fakeProver(async () => proofResponse()))

    const queued = await runner.enqueue(TENANT, "msg-1")
    expect(queued.result).toBe("queued")
    if (queued.result === "unknown-invoice") throw new Error("unreachable")
    expect(queued.job.state).toBe("queued")
    expect(queued.job.startedAt).toBeNull()

    await runner.idle()

    const job = await store.proofJob(TENANT, queued.job.id)
    expect(job?.state).toBe("proven")
    expect(job?.startedAt).not.toBeNull()
    expect(job?.finishedAt).not.toBeNull()
    expect(job?.error).toBeNull()
    // Minor units in the job, the decimal a person reads on the invoice. Same total, twice stated.
    expect(job?.proven).toMatchObject({ amountMinor: "74400", currency: "GBP" })

    const row = await store.invoice(TENANT, "msg-1")
    expect(row?.proven).toMatchObject({ value: "744.00", currency: "GBP" })
    expect(row?.proven?.proofReference).toBe(job?.proven?.proofRef)
    expect(row?.proofJob).toMatchObject({ state: "proven" })
    // The classifier's reading is untouched by proving: two claims, two columns.
    expect(row?.parsed?.value).toBe("744.00")

    expect(events.map((e) => e.event)).toEqual(["proof.queued", "proof.started", "proof.proven"])
    const proven = events.find((e) => e.event === "proof.proven")
    expect(proven).toMatchObject({ anchored: true })
  })

  it("holds the proof behind the reference the row stores", async () => {
    const { runner } = runnerWith(fakeProver(async () => proofResponse()))
    await runner.enqueue(TENANT, "msg-1")
    await runner.idle()

    const row = await store.invoice(TENANT, "msg-1")
    const held = runner.proof(row!.proven!.proofReference)
    expect(held?.proof).toEqual([PROOF_NEEDLE, "0x02"])
    expect(runner.proof("sha256:nothing")).toBeNull()
  })

  it("joins a running job rather than proving one message twice", async () => {
    let release: (() => void) | null = null
    const held = new Promise<void>((r) => (release = r))
    const prover = fakeProver(async () => {
      await held
      return proofResponse()
    })
    const { runner } = runnerWith(prover)

    const first = await runner.enqueue(TENANT, "msg-1")
    if (first.result === "unknown-invoice") throw new Error("unreachable")
    // Wait for the claim, so the second click lands against a job that is genuinely running.
    while ((await store.proofJob(TENANT, first.job.id))?.state !== "proving") {
      await new Promise((r) => setTimeout(r, 5))
    }

    const second = await runner.enqueue(TENANT, "msg-1")
    expect(second.result).toBe("joined")
    if (second.result === "unknown-invoice") throw new Error("unreachable")
    expect(second.job.id).toBe(first.job.id)

    release!()
    await runner.idle()
    expect(prover.calls).toHaveLength(1)
  })

  it("refuses to queue a proof of a message it has no row for", async () => {
    const { runner } = runnerWith(fakeProver(async () => proofResponse()))
    expect((await runner.enqueue(TENANT, "never-scanned")).result).toBe("unknown-invoice")
  })

  it("proves again once a job has finished", async () => {
    const prover = fakeProver(async () => proofResponse())
    const { runner } = runnerWith(prover)
    await runner.enqueue(TENANT, "msg-1")
    await runner.idle()
    expect((await runner.enqueue(TENANT, "msg-1")).result).toBe("queued")
    await runner.idle()
    expect(prover.calls).toHaveLength(2)
  })
})

describe("a job that fails", () => {
  it("records why, and leaves the total unproven", async () => {
    const { runner, events } = runnerWith(
      fakeProver(async () => {
        throw new ProveFailure("the prover refused: anchor_mismatch", false, 409)
      }),
    )
    const queued = await runner.enqueue(TENANT, "msg-1")
    if (queued.result === "unknown-invoice") throw new Error("unreachable")
    await runner.idle()

    const job = await store.proofJob(TENANT, queued.job.id)
    expect(job?.state).toBe("failed")
    expect(job?.error).toContain("anchor_mismatch")
    expect(job?.finishedAt).not.toBeNull()
    expect(job?.proven).toBeNull()

    const row = await store.invoice(TENANT, "msg-1")
    expect(row?.proven).toBeNull()
    expect(row?.proofJob).toMatchObject({ state: "failed" })
    expect(events.map((e) => e.event)).toContain("proof.failed")
  })

  it("does not retry a refusal that will refuse identically forever", async () => {
    const prover = fakeProver(async () => {
      throw new ProveFailure("the prover refused: dkim_fail", false, 422)
    })
    const { runner } = runnerWith(prover, { maxAttempts: 5 })
    await runner.enqueue(TENANT, "msg-1")
    await runner.idle()
    expect(prover.calls).toHaveLength(1)
  })

  it("retries a transient failure and stops at the ceiling", async () => {
    const prover = fakeProver(async () => {
      throw new ProveFailure("the prover is unreachable", true)
    })
    const { runner, events } = runnerWith(prover, { maxAttempts: 2 })
    const queued = await runner.enqueue(TENANT, "msg-1")
    if (queued.result === "unknown-invoice") throw new Error("unreachable")
    await runner.idle()

    expect(prover.calls).toHaveLength(2)
    const job = await store.proofJob(TENANT, queued.job.id)
    expect(job?.state).toBe("failed")
    expect(job?.attempts).toBe(2)
    expect(events.filter((e) => e.event === "proof.retry")).toHaveLength(1)
  })

  it("waits out a rate-limited mailbox and gives up on a revoked grant", async () => {
    const gmailRefuses = (error: GmailApiError, maxAttempts: number) => {
      let calls = 0
      const runner = createProofRunner({
        store,
        messages: {
          async getRawMessage() {
            calls++
            throw error
          },
        },
        mail,
        prover: fakeProver(async () => proofResponse()),
        report: () => {},
        maxAttempts,
      })
      return { runner, fetched: () => calls }
    }

    const limited = gmailRefuses(new GmailApiError(429, "slow down"), 2)
    await limited.runner.enqueue(TENANT, "msg-1")
    await limited.runner.idle()
    expect(limited.fetched()).toBe(2)

    await truncateAll(pool)
    await store.upsertTenant({ id: TENANT, mailbox: MAILBOX })
    await store.upsertScanned(TENANT, scanned())

    // A grant that no longer covers the mailbox will not start covering it on the next attempt.
    const revoked = gmailRefuses(
      new GmailApiError(403, "insufficient permissions", { reason: "forbidden" }),
      5,
    )
    const queued = await revoked.runner.enqueue(TENANT, "msg-1")
    if (queued.result === "unknown-invoice") throw new Error("unreachable")
    await revoked.runner.idle()
    expect(revoked.fetched()).toBe(1)
    const job = await store.proofJob(TENANT, queued.job.id)
    expect(job?.state).toBe("failed")
    expect(job?.attempts).toBe(1)
  })
})

describe("the no-body rule", () => {
  it("stores nothing of the message and nothing of the proof", async () => {
    const { runner } = runnerWith(fakeProver(async () => proofResponse()))
    await runner.enqueue(TENANT, "msg-1")
    await runner.idle()
    expect((await store.invoice(TENANT, "msg-1"))?.proven).not.toBeNull()

    const tables = await pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    )
    expect(tables.rows.length).toBeGreaterThan(0)
    for (const { tablename } of tables.rows) {
      // The whole row as text catches every column, jsonb included.
      const hit = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${tablename} t WHERE t::text LIKE $1 OR t::text LIKE $2`,
        [`%${NEEDLE}%`, `%${PROOF_NEEDLE}%`],
      )
      expect({ table: tablename, rows: hit.rows[0]!.n }).toEqual({ table: tablename, rows: 0 })
    }
  })
})

describe("a process that died mid-proof", () => {
  it("releases the job it was holding and runs it again", async () => {
    const prover = fakeProver(async () => proofResponse())
    const { runner, events } = runnerWith(prover)

    // What a killed runner leaves behind: claimed, counted, and nothing in memory to resume from.
    await store.enqueueProof(TENANT, "msg-1", "stranded-job")
    const claimed = await store.claimProofJob()
    expect(claimed?.state).toBe("proving")

    await runner.start()
    await runner.idle()

    const job = await store.proofJob(TENANT, "stranded-job")
    expect(job?.state).toBe("proven")
    // The attempt the dead process spent is still counted against it.
    expect(job?.attempts).toBe(2)
    expect(events.find((e) => e.event === "proof.released")).toMatchObject({ count: 1 })
  })
})
