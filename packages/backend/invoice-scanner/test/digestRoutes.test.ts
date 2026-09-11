import { createHash } from "node:crypto"
import express, { type Request } from "express"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import type { MailboxScanner } from "../src/mailCore.js"
import type { MailCoreOps } from "../src/scan/index.js"
import { PgInvoiceStore } from "../src/store/PgInvoiceStore.js"
import { CREDENTIAL_HEADERS, type TenantCredentialVerifier } from "../src/routes/gate.js"
import {
  DIGEST_PREIMAGE,
  INGEST_PREIMAGE,
  MARK_PAID_PREIMAGE,
  SCAN_PREIMAGE,
  createInvoiceRouter,
} from "../src/routes/invoiceRouter.js"
import { MAILBOX, TENANT, scanned, testPool, truncateAll, withServer } from "./fixtures.js"
import { fakeMail } from "./harness/scan.js"

const pool = testPool()
const store = new PgInvoiceStore(pool)
const HEADER = CREDENTIAL_HEADERS[0]
/** The configured search the widened one-off is derived from. */
const SCAN_QUERY = "subject:invoice after:2025/06/01"

/** Possession of the tenant's secret is a signature over the endpoint's preimage, and nothing else. */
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

function appWith(
  over: {
    verifiers?: TenantCredentialVerifier[]
    scanner?: MailboxScanner
    mail?: MailCoreOps
    testMode?: boolean
  } = {},
) {
  const app = express()
  app.use(express.json())
  app.use(
    "/tenants",
    createInvoiceRouter({
      store,
      query: SCAN_QUERY,
      gate: {
        testMode: over.testMode ?? false,
        verifiers: over.verifiers ?? [new StubVerifier()],
        tenants: store,
      },
      scanner: over.scanner,
      mail: over.mail,
    }),
  )
  return app
}

beforeEach(async () => {
  await truncateAll(pool)
  await store.upsertTenant({ id: TENANT, mailbox: MAILBOX })
})

afterAll(async () => {
  await pool.end()
})

describe("the gate", () => {
  it("refuses a request with no credential", async () => {
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/digest`)
      expect(res.status).toBe(401)
    })
  })

  it("refuses a credential minted for a different endpoint", async () => {
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [HEADER]: credential(TENANT, SCAN_PREIMAGE(TENANT)) },
      })
      expect(res.status).toBe(401)
    })
  })

  it("refuses a caller reaching for another business's mailbox", async () => {
    await store.upsertTenant({ id: "other", mailbox: "ap@other.example" })
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/other/digest`, {
        headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE("other")) },
      })
      expect(res.status).toBe(401)
    })
  })

  it("answers 503, not 401, when no verifier is configured", async () => {
    await withServer(appWith({ verifiers: [] }), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/digest`, {
        headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE(TENANT)) },
      })
      expect(res.status).toBe(503)
    })
  })

  it("reports an unknown tenant behind a valid credential", async () => {
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/ghost/digest`, {
        headers: { [HEADER]: credential("ghost", DIGEST_PREIMAGE("ghost")) },
      })
      expect(res.status).toBe(404)
    })
  })
})

describe("POST /invoices", () => {
  const RAW = Buffer.from("Subject: Invoice 42\r\n\r\nTotal 744.00 GBP\r\n").toString("base64")
  const post = (base: string, body: unknown, header?: string) =>
    fetch(`${base}/tenants/${TENANT}/invoices`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(header ? { [HEADER]: header } : {}),
      },
      body: JSON.stringify(body),
    })
  const ingest = (base: string, body: { messageId: string; raw: string; threadId?: string }) =>
    post(base, body, credential(TENANT, INGEST_PREIMAGE(TENANT, body.messageId)))

  it("answers 503 when no mail reader is configured", async () => {
    await withServer(appWith(), async (base) => {
      const res = await ingest(base, { messageId: "m-1", raw: RAW })
      expect(res.status).toBe(503)
    })
  })

  it("files a posted message the way the scanner files a fetched one", async () => {
    await withServer(appWith({ mail: fakeMail() }), async (base) => {
      const res = await ingest(base, { messageId: "m-1", threadId: "t-1", raw: RAW })
      expect(res.status).toBe(201)
      const body = (await res.json()) as { inserted: boolean; invoice: { messageId: string } }
      expect(body.inserted).toBe(true)
      expect(body.invoice.messageId).toBe("m-1")

      const row = await store.invoice(TENANT, "m-1")
      expect(row?.gmailThreadId).toBe("t-1")
      expect(row?.parsed?.value).toBe("744.00")
      expect(row?.verification.status).toBe("pass")
    })
  })

  it("refreshes the findings of a message already on file, and says so", async () => {
    await withServer(appWith({ mail: fakeMail() }), async (base) => {
      expect((await ingest(base, { messageId: "m-1", raw: RAW })).status).toBe(201)
      const again = await ingest(base, { messageId: "m-1", raw: RAW })
      expect(again.status).toBe(200)
      expect(((await again.json()) as { inserted: boolean }).inserted).toBe(false)
    })
  })

  it("refuses a message that is not an invoice, naming the verdict it did reach", async () => {
    await withServer(appWith({ mail: fakeMail({ extract: () => null }) }), async (base) => {
      const res = await ingest(base, { messageId: "m-1", raw: RAW })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ error: "message is not an invoice", dkim: "pass" })
      expect(await store.invoice(TENANT, "m-1")).toBeNull()
    })
  })

  it("refuses bytes that are not base64 rather than filing a different message", async () => {
    await withServer(appWith({ mail: fakeMail() }), async (base) => {
      const res = await ingest(base, { messageId: "m-1", raw: "not*base64*" })
      expect(res.status).toBe(400)
    })
  })

  it("binds the credential to the one message being filed", async () => {
    await withServer(appWith({ mail: fakeMail() }), async (base) => {
      const res = await post(
        base,
        { messageId: "m-1", raw: RAW },
        credential(TENANT, INGEST_PREIMAGE(TENANT, "m-2")),
      )
      expect(res.status).toBe(401)
    })
  })

  /** The extension has no credential. In test mode the tenant row is all the gate asks for. */
  it("takes an uncredentialed post in test mode", async () => {
    await withServer(appWith({ mail: fakeMail(), testMode: true }), async (base) => {
      const res = await post(base, { messageId: "m-1", raw: RAW })
      expect(res.status).toBe(201)
    })
  })
})

describe("GET /digest", () => {
  beforeEach(async () => {
    await store.upsertScanned(TENANT, scanned())
    await store.upsertScanned(
      TENANT,
      scanned({
        gmailMessageId: "msg-2",
        receivedAt: new Date("2026-09-02T09:00:00Z"),
        extraction: {
          payeeDomain: "github.com",
          amount: { value: "2133.88", currency: "USD", margin: 3.1, candidates: 4 },
          reference: null,
          dueDate: null,
          payout: null,
        },
      }),
    )
    await store.recordProof(TENANT, "msg-2", {
      value: "2133.88",
      currency: "USD",
      proofReference: "proof-2",
    })
  })

  const get = (base: string, qs = "") =>
    fetch(`${base}/tenants/${TENANT}/digest${qs}`, {
      headers: { [HEADER]: credential(TENANT, DIGEST_PREIMAGE(TENANT)) },
    })

  it("keeps a parsed total and a proven total in separate fields", async () => {
    await withServer(appWith(), async (base) => {
      const body = await (await get(base)).json()
      const unproven = body.invoices.find((i: any) => i.messageId === "msg-1")
      const proven = body.invoices.find((i: any) => i.messageId === "msg-2")

      expect(unproven.amount).toEqual({
        parsed: { value: "744.00", currency: "GBP", margin: 4.2, candidates: 7 },
        proven: null,
      })
      expect(proven.amount.parsed.value).toBe("2133.88")
      expect(proven.amount.proven).toMatchObject({ value: "2133.88", proofReference: "proof-2" })

      // No flattened scalar for a client to reach for without saying which reading it wants.
      expect(unproven.amount.value).toBeUndefined()
      expect(unproven.value).toBeUndefined()
    })
  })

  it("carries the verdict whole, repair included", async () => {
    await withServer(appWith(), async (base) => {
      const body = await (await get(base)).json()
      const row = body.invoices.find((i: any) => i.messageId === "msg-1")
      expect(row.verification).toEqual({
        status: "pass",
        signingDomain: "harbourfreight.example",
        selector: "mail1",
        aligned: true,
        repair: { attempted: true, applied: "gateway-html-footer" },
      })
    })
  })

  it("separates a first-time payee from one this tenant has paid", async () => {
    await store.markPaid(TENANT, "msg-1", "0xtx-1")
    await store.upsertScanned(TENANT, scanned({ gmailMessageId: "msg-3" }))
    await withServer(appWith(), async (base) => {
      const body = await (await get(base)).json()
      const known = body.invoices.find((i: any) => i.messageId === "msg-3")
      const fresh = body.invoices.find((i: any) => i.messageId === "msg-2")
      expect(known.payee).toMatchObject({
        domain: "harbourfreight.example",
        firstTime: false,
        timesPaid: 1,
      })
      expect(fresh.payee).toMatchObject({ domain: "github.com", firstTime: true, timesPaid: 0 })
    })
  })

  it("filters by state, and totals the filtered set rather than the page", async () => {
    await store.markPaid(TENANT, "msg-1", "0xtx-1")
    await withServer(appWith(), async (base) => {
      const body = await (await get(base, "?state=unpaid")).json()
      expect(body.invoices.map((i: any) => i.messageId)).toEqual(["msg-2"])
      expect(body.totals.parsed).toEqual([{ currency: "USD", total: "2133.88", count: 1 }])
    })
  })

  it("refuses an unknown state and a malformed cursor", async () => {
    await withServer(appWith(), async (base) => {
      expect((await get(base, "?state=settled")).status).toBe(400)
      expect((await get(base, "?cursor=%2F%2Fnot-a-cursor")).status).toBe(400)
    })
  })

  it("carries the triage, lists what cannot be proved last, and leaves it out of the total", async () => {
    await store.upsertScanned(
      TENANT,
      scanned({
        gmailMessageId: "msg-3",
        receivedAt: new Date("2026-09-03T09:00:00Z"),
        provability: { level: "none", reasons: ["the message names no payable total"] },
      }),
    )
    await withServer(appWith(), async (base) => {
      const body = await (await get(base)).json()
      expect(body.invoices.map((i: any) => i.messageId)).toEqual(["msg-2", "msg-1", "msg-3"])
      expect(body.invoices[2].provability).toEqual({
        level: "none",
        reasons: ["the message names no payable total"],
      })
      expect(body.invoices[0].provability).toEqual({ level: "full", reasons: [] })
      expect(body.totals.parsed).toEqual([
        { currency: "GBP", total: "744.00", count: 1 },
        { currency: "USD", total: "2133.88", count: 1 },
      ])
    })
  })

  it("pages with the cursor it handed back", async () => {
    await withServer(appWith(), async (base) => {
      const first = await (await get(base, "?limit=1")).json()
      expect(first.invoices.map((i: any) => i.messageId)).toEqual(["msg-2"])
      const second = await (await get(base, `?limit=1&cursor=${first.nextCursor}`)).json()
      expect(second.invoices.map((i: any) => i.messageId)).toEqual(["msg-1"])
      expect(second.nextCursor).toBeNull()
    })
  })
})

describe("POST /invoices/:messageId/paid", () => {
  const mark = (base: string, tx: string, messageId = "msg-1") =>
    fetch(`${base}/tenants/${TENANT}/invoices/${messageId}/paid`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [HEADER]: credential(TENANT, MARK_PAID_PREIMAGE(TENANT, messageId, tx)),
      },
      body: JSON.stringify({ txReference: tx }),
    })

  beforeEach(async () => {
    await store.upsertScanned(TENANT, scanned())
  })

  it("settles the row and counts the payee", async () => {
    await withServer(appWith(), async (base) => {
      const body = await (await mark(base, "0xtx-1")).json()
      expect(body).toMatchObject({ state: "paid", changed: true })
      expect(body.payee).toMatchObject({ domain: "harbourfreight.example", timesPaid: 1 })
      expect(body.invoice.payment).toMatchObject({ state: "paid", txReference: "0xtx-1" })
    })
  })

  it("is idempotent for the same transaction and a conflict for a different one", async () => {
    await withServer(appWith(), async (base) => {
      await mark(base, "0xtx-1")
      const repeat = await mark(base, "0xtx-1")
      expect(repeat.status).toBe(200)
      expect(await repeat.json()).toMatchObject({ changed: false })

      const other = await mark(base, "0xtx-2")
      expect(other.status).toBe(409)
      expect(await other.json()).toMatchObject({ txReference: "0xtx-1" })
    })
  })

  it("binds the credential to the transaction it names", async () => {
    await withServer(appWith(), async (base) => {
      const res = await fetch(`${base}/tenants/${TENANT}/invoices/msg-1/paid`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HEADER]: credential(TENANT, MARK_PAID_PREIMAGE(TENANT, "msg-1", "0xtx-1")),
        },
        body: JSON.stringify({ txReference: "0xtx-elsewhere" }),
      })
      expect(res.status).toBe(401)
    })
  })

  it("reports an unknown invoice", async () => {
    await withServer(appWith(), async (base) => {
      expect((await mark(base, "0xtx-1", "nope")).status).toBe(404)
    })
  })
})

describe("POST /scan", () => {
  const trigger = (base: string) =>
    fetch(`${base}/tenants/${TENANT}/scan`, {
      method: "POST",
      headers: { [HEADER]: credential(TENANT, SCAN_PREIMAGE(TENANT)) },
    })

  it("says so when no scanner is wired rather than reporting an empty mailbox", async () => {
    await withServer(appWith(), async (base) => {
      expect((await trigger(base)).status).toBe(503)
    })
  })

  it("persists what the scanner found and advances the cursor", async () => {
    const cursors: (string | null)[] = []
    const scanner: MailboxScanner = {
      async scan({ mailbox, sinceHistoryId }) {
        expect(mailbox).toBe(MAILBOX)
        cursors.push(sinceHistoryId)
        return { invoices: [scanned(), scanned({ gmailMessageId: "msg-2" })], historyId: "424242" }
      },
    }
    await withServer(appWith({ scanner }), async (base) => {
      expect(await (await trigger(base)).json()).toEqual({
        scanned: 2,
        new: 2,
        historyId: "424242",
      })
      const again = await (await trigger(base)).json()
      // Re-finding the same two messages adds nothing, and the second scan resumes from the cursor.
      expect(again).toMatchObject({ scanned: 2, new: 0 })
      expect(cursors).toEqual([null, "424242"])
      expect(await store.syncState(TENANT)).toMatchObject({
        historyId: "424242",
        consecutiveFailures: 0,
        scanning: false,
      })
    })
  })

  // The digest's "search further back" button. A widened search drops the cursor, because Gmail's
  // history API takes no query and would answer for the old window.
  it("widens the configured search and runs a full pass for it", async () => {
    const seen: { query?: string; since: string | null }[] = []
    const scanner: MailboxScanner = {
      async scan({ queryOverride, sinceHistoryId }) {
        seen.push({ query: queryOverride, since: sinceHistoryId })
        return { invoices: [], historyId: "77" }
      },
    }
    await withServer(appWith({ scanner }), async (base) => {
      await trigger(base)
      await fetch(`${base}/tenants/${TENANT}/scan?months=12`, {
        method: "POST",
        headers: { [HEADER]: credential(TENANT, SCAN_PREIMAGE(TENANT)) },
      })
      expect(seen).toEqual([
        { query: undefined, since: null },
        { query: "subject:invoice after:2024/06/01", since: null },
      ])
    })
  })

  it("leaves the cursor where it was when the scan throws, and releases the lease", async () => {
    const scanner: MailboxScanner = {
      async scan() {
        throw new Error("refresh token expired")
      },
    }
    await withServer(appWith({ scanner }), async (base) => {
      expect((await trigger(base)).status).toBe(502)
      const sync = (await store.syncState(TENANT))!
      expect(sync.historyId).toBeNull()
      expect(sync.consecutiveFailures).toBe(1)
      expect(sync.lastError).toBe("refresh token expired")
      expect(sync.scanning).toBe(false)
    })
  })

  it("refuses a second trigger while a scan holds the lease", async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    const scanner: MailboxScanner = {
      async scan() {
        await held
        return { invoices: [], historyId: "1" }
      },
    }
    await withServer(appWith({ scanner }), async (base) => {
      const running = trigger(base)
      await new Promise((r) => setTimeout(r, 100))
      const second = await trigger(base)
      expect(second.status).toBe(409)
      expect(second.headers.get("retry-after")).not.toBeNull()
      release()
      expect((await running).status).toBe(200)
    })
  })
})
