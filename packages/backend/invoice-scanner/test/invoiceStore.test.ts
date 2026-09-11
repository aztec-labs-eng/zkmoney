import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { PgInvoiceStore } from "../src/store/PgInvoiceStore.js"
import { createScanStore } from "../src/store/index.js"
import {
  CLEAN_PASS,
  MAILBOX,
  REPAIRED_PASS,
  TENANT,
  scanned,
  testPool,
  truncateAll,
} from "./fixtures.js"

const pool = testPool()
const store = new PgInvoiceStore(pool)

beforeEach(async () => {
  await truncateAll(pool)
  await store.upsertTenant({ id: TENANT, mailbox: MAILBOX, displayName: "Spilsbury Holdings" })
})

afterAll(async () => {
  await pool.end()
})

describe("exact money", () => {
  it("round-trips the decimal the sender wrote, trailing zero included", async () => {
    await store.upsertScanned(TENANT, scanned())
    const row = await store.invoice(TENANT, "msg-1")
    expect(row?.parsed?.value).toBe("744.00")
    expect(typeof row?.parsed?.value).toBe("string")
  })

  it("survives a figure no float can hold", async () => {
    await store.upsertScanned(
      TENANT,
      scanned({
        gmailMessageId: "msg-cents",
        extraction: {
          payeeDomain: "harbourfreight.example",
          amount: { value: "10000000.07", currency: "GBP", margin: 1, candidates: 2 },
          reference: null,
          dueDate: null,
          payout: null,
        },
      }),
    )
    const row = await store.invoice(TENANT, "msg-cents")
    expect(row?.parsed?.value).toBe("10000000.07")
  })

  it("refuses a number where an exact decimal string belongs", async () => {
    const bad = scanned({
      gmailMessageId: "msg-float",
      extraction: {
        payeeDomain: "harbourfreight.example",
        amount: { value: 760.8 as unknown as string, currency: "GBP", margin: 1, candidates: 2 },
        reference: null,
        dueDate: null,
        payout: null,
      },
    })
    await expect(store.upsertScanned(TENANT, bad)).rejects.toThrow(/never a number/)
  })

  it("refuses an amount with no currency", async () => {
    const bad = scanned({
      gmailMessageId: "msg-nocur",
      extraction: {
        payeeDomain: "harbourfreight.example",
        amount: { value: "10.00", currency: "pounds", margin: 1, candidates: 1 },
        reference: null,
        dueDate: null,
        payout: null,
      },
    })
    await expect(store.upsertScanned(TENANT, bad)).rejects.toThrow(/ISO 4217/)
  })
})

describe("the DKIM verdict", () => {
  it("keeps repair separate from the verdict", async () => {
    await store.upsertScanned(TENANT, scanned())
    const v = (await store.invoice(TENANT, "msg-1"))!.verification
    expect(v).toEqual({
      status: "pass",
      signingDomain: "harbourfreight.example",
      selector: "mail1",
      aligned: true,
      repair: { attempted: true, applied: "gateway-html-footer" },
    })
  })

  it("distinguishes a sender that never signed from a signature that did not verify", async () => {
    await store.upsertScanned(
      TENANT,
      scanned({ gmailMessageId: "unsigned", dkim: { status: "absent" } }),
    )
    await store.upsertScanned(
      TENANT,
      scanned({
        gmailMessageId: "forged",
        dkim: {
          status: "fail",
          signingDomain: "harbourfreight.example",
          reason: "body hash did not verify after repair",
          repair: { attempted: true, applied: null },
        },
      }),
    )
    expect((await store.invoice(TENANT, "unsigned"))!.verification.status).toBe("absent")
    const failed = (await store.invoice(TENANT, "forged"))!.verification
    expect(failed).toMatchObject({ status: "fail", repair: { attempted: true, applied: null } })
  })

  it("records a verification that could not run as retryable error, not failure", async () => {
    await store.upsertScanned(
      TENANT,
      scanned({ gmailMessageId: "err", dkim: { status: "error", reason: "dns lookup failed" } }),
    )
    expect((await store.invoice(TENANT, "err"))!.verification).toEqual({
      status: "error",
      reason: "dns lookup failed",
    })
  })
})

describe("re-scanning a message", () => {
  it("refreshes what was found and preserves what the tenant decided", async () => {
    const first = await store.upsertScanned(TENANT, scanned())
    expect(first.inserted).toBe(true)
    await store.markPaid(TENANT, "msg-1", "0xtx-1")
    await store.recordProof(TENANT, "msg-1", {
      value: "744.00",
      currency: "GBP",
      proofReference: "proof-1",
    })
    const before = await store.invoice(TENANT, "msg-1")

    const again = await store.upsertScanned(
      TENANT,
      scanned({ subject: "Reminder: invoice #INV-2026-0527", dkim: CLEAN_PASS }),
    )
    expect(again.inserted).toBe(false)

    const after = (await store.invoice(TENANT, "msg-1"))!
    expect(after.subject).toBe("Reminder: invoice #INV-2026-0527")
    expect(after.verification.status).toBe("pass")
    expect(after.paymentState).toBe("paid")
    expect(after.paidTxReference).toBe("0xtx-1")
    expect(after.proven?.value).toBe("744.00")
    expect(after.firstSeenAt.getTime()).toBe(before!.firstSeenAt.getTime())
  })
})

describe("parsed versus proven", () => {
  it("leaves proven null while only the classifier has read the total", async () => {
    await store.upsertScanned(TENANT, scanned())
    const row = (await store.invoice(TENANT, "msg-1"))!
    expect(row.parsed).toMatchObject({
      value: "744.00",
      currency: "GBP",
      margin: 4.2,
      candidates: 7,
    })
    expect(row.proven).toBeNull()
  })

  it("keeps a proof that disagrees with the classifier as its own value", async () => {
    await store.upsertScanned(TENANT, scanned())
    await store.recordProof(TENANT, "msg-1", {
      value: "620.00",
      currency: "GBP",
      proofReference: "proof-2",
    })
    const row = (await store.invoice(TENANT, "msg-1"))!
    expect(row.parsed?.value).toBe("744.00")
    expect(row.proven?.value).toBe("620.00")
  })
})

describe("payee history", () => {
  it("counts a payee only when a mark actually settles a row", async () => {
    await store.upsertScanned(TENANT, scanned())
    expect((await store.invoice(TENANT, "msg-1"))!.payee.timesPaid).toBe(0)

    const paid = await store.markPaid(TENANT, "msg-1", "0xtx-1")
    expect(paid).toMatchObject({ result: "paid" })

    const repeat = await store.markPaid(TENANT, "msg-1", "0xtx-1")
    expect(repeat).toEqual({ result: "already-paid", txReference: "0xtx-1" })

    const history = await store.payeeHistory(TENANT)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ domain: "harbourfreight.example", timesPaid: 1 })
  })

  it("marks the second invoice from a known payee as not first-time", async () => {
    await store.upsertScanned(TENANT, scanned())
    await store.markPaid(TENANT, "msg-1", "0xtx-1")
    await store.upsertScanned(TENANT, scanned({ gmailMessageId: "msg-2" }))
    const row = (await store.invoice(TENANT, "msg-2"))!
    expect(row.payee.timesPaid).toBe(1)
    expect(row.payee.lastPaidAt).not.toBeNull()
  })

  it("refuses to re-settle against a different transaction", async () => {
    await store.upsertScanned(TENANT, scanned())
    await store.markPaid(TENANT, "msg-1", "0xtx-1")
    expect(await store.markPaid(TENANT, "msg-1", "0xtx-2")).toEqual({
      result: "conflict",
      txReference: "0xtx-1",
    })
    expect((await store.payeeHistory(TENANT))[0].timesPaid).toBe(1)
  })

  it("reports an unknown invoice rather than creating one", async () => {
    expect(await store.markPaid(TENANT, "nope", "0xtx-1")).toEqual({ result: "not-found" })
  })
})

describe("the digest", () => {
  const at = (iso: string) => new Date(iso)

  beforeEach(async () => {
    await store.upsertScanned(
      TENANT,
      scanned({ gmailMessageId: "a", receivedAt: at("2026-09-01T09:00:00Z") }),
    )
    await store.upsertScanned(
      TENANT,
      scanned({ gmailMessageId: "b", receivedAt: at("2026-09-02T09:00:00Z") }),
    )
    await store.upsertScanned(
      TENANT,
      scanned({ gmailMessageId: "c", receivedAt: at("2026-09-02T09:00:00Z") }),
    )
  })

  it("orders newest first and pages a same-timestamp boundary without repeating a row", async () => {
    const first = await store.digest(TENANT, { limit: 2 })
    expect(first.invoices.map((i) => i.gmailMessageId)).toEqual(["c", "b"])
    expect(first.nextCursor).not.toBeNull()

    const second = await store.digest(TENANT, { limit: 2, cursor: first.nextCursor! })
    expect(second.invoices.map((i) => i.gmailMessageId)).toEqual(["a"])
    expect(second.nextCursor).toBeNull()
  })

  it("filters by payment state", async () => {
    await store.markPaid(TENANT, "a", "0xtx-a")
    const unpaid = await store.digest(TENANT, { states: ["unpaid"], limit: 10 })
    expect(unpaid.invoices.map((i) => i.gmailMessageId)).toEqual(["c", "b"])
    const paid = await store.digest(TENANT, { states: ["paid"], limit: 10 })
    expect(paid.invoices.map((i) => i.gmailMessageId)).toEqual(["a"])
  })

  it("sums each currency exactly and never mixes the parsed total with the proven one", async () => {
    await store.recordProof(TENANT, "a", { value: "744.00", currency: "GBP", proofReference: "p" })
    await store.upsertScanned(
      TENANT,
      scanned({
        gmailMessageId: "usd",
        receivedAt: at("2026-09-03T09:00:00Z"),
        extraction: {
          payeeDomain: "github.com",
          amount: { value: "2133.88", currency: "USD", margin: 3, candidates: 4 },
          reference: null,
          dueDate: null,
          payout: null,
        },
      }),
    )

    const totals = await store.totals(TENANT)
    expect(totals.parsed).toEqual([
      { currency: "GBP", total: "2232.00", count: 3 },
      { currency: "USD", total: "2133.88", count: 1 },
    ])
    expect(totals.proven).toEqual([{ currency: "GBP", total: "744.00", count: 1 }])
  })

  it("scopes every row to its own tenant", async () => {
    await store.upsertTenant({ id: "other", mailbox: "ap@other.example" })
    await store.upsertScanned("other", scanned({ gmailMessageId: "a" }))
    const mine = await store.digest(TENANT, { limit: 10 })
    const theirs = await store.digest("other", { limit: 10 })
    expect(mine.invoices).toHaveLength(3)
    expect(theirs.invoices).toHaveLength(1)
  })
})

describe("provability", () => {
  const at = (iso: string) => new Date(iso)
  const level = (l: "full" | "partial" | "none", reasons: string[] = []) => ({ level: l, reasons })
  const MARK = "the figure is printed without a currency mark the leaves can read"

  it("round-trips the triage, and leaves a row nobody triaged null", async () => {
    await store.upsertScanned(TENANT, scanned({ provability: level("partial", [MARK]) }))
    await store.upsertScanned(TENANT, scanned({ gmailMessageId: "old", provability: undefined }))
    expect((await store.invoice(TENANT, "msg-1"))!.provability).toEqual(level("partial", [MARK]))
    expect((await store.invoice(TENANT, "old"))!.provability).toBeNull()
  })

  it("a re-scan refreshes the triage like any other finding", async () => {
    await store.upsertScanned(TENANT, scanned({ provability: level("none", ["x"]) }))
    await store.upsertScanned(TENANT, scanned())
    expect((await store.invoice(TENANT, "msg-1"))!.provability).toEqual(level("full"))
  })

  describe("the digest", () => {
    beforeEach(async () => {
      const rows: [string, string, ReturnType<typeof level> | undefined][] = [
        ["none-new", "2026-09-04T09:00:00Z", level("none", ["the message names no payable total"])],
        ["full-old", "2026-09-01T09:00:00Z", level("full")],
        ["partial", "2026-09-03T09:00:00Z", level("partial", [MARK])],
        ["full-new", "2026-09-02T09:00:00Z", level("full")],
        ["untriaged", "2026-09-05T09:00:00Z", undefined],
      ]
      for (const [id, when, provability] of rows) {
        await store.upsertScanned(
          TENANT,
          scanned({ gmailMessageId: id, receivedAt: at(when), provability }),
        )
      }
    })

    it("lists full first, then partial, then untriaged, then none; newest first within each", async () => {
      const page = await store.digest(TENANT, { limit: 10 })
      expect(page.invoices.map((i) => i.gmailMessageId)).toEqual([
        "full-new",
        "full-old",
        "partial",
        "untriaged",
        "none-new",
      ])
    })

    it("pages across a section boundary without repeating or dropping a row", async () => {
      const first = await store.digest(TENANT, { limit: 2 })
      expect(first.invoices.map((i) => i.gmailMessageId)).toEqual(["full-new", "full-old"])
      const second = await store.digest(TENANT, { limit: 2, cursor: first.nextCursor! })
      expect(second.invoices.map((i) => i.gmailMessageId)).toEqual(["partial", "untriaged"])
      const third = await store.digest(TENANT, { limit: 2, cursor: second.nextCursor! })
      expect(third.invoices.map((i) => i.gmailMessageId)).toEqual(["none-new"])
      expect(third.nextCursor).toBeNull()
    })

    it("counts full, partial and untriaged toward the total, and never none", async () => {
      const totals = await store.totals(TENANT)
      expect(totals.parsed).toEqual([{ currency: "GBP", total: "2976.00", count: 4 }])
    })
  })
})

describe("scan state", () => {
  it("refuses a second scan while the first holds the lease", async () => {
    const first = await store.beginScan(TENANT, 900)
    expect(first).toMatchObject({ result: "started", mailbox: MAILBOX, sinceHistoryId: null })
    expect(await store.beginScan(TENANT, 900)).toMatchObject({ result: "busy" })
  })

  it("advances the cursor only on a scan that completed", async () => {
    await store.beginScan(TENANT, 900)
    await store.finishScan(TENANT, "998877")
    expect(await store.syncState(TENANT)).toMatchObject({
      historyId: "998877",
      consecutiveFailures: 0,
      scanning: false,
    })

    await store.beginScan(TENANT, 900)
    await store.failScan(TENANT, "token expired")
    const after = (await store.syncState(TENANT))!
    expect(after.historyId).toBe("998877")
    expect(after.consecutiveFailures).toBe(1)
    expect(after.lastError).toBe("token expired")
    expect(after.scanning).toBe(false)
  })

  it("hands a lapsed lease to the next scan", async () => {
    await store.beginScan(TENANT, 0)
    expect(await store.beginScan(TENANT, 900)).toMatchObject({ result: "started" })
  })

  it("reports an unknown tenant", async () => {
    expect(await store.beginScan("nobody", 900)).toEqual({ result: "unknown-tenant" })
  })
})

describe("the view the scan loop writes through", () => {
  const scan = createScanStore(pool)

  it("lists a connected mailbox and provisions the tenant it belongs to", async () => {
    await pool.query("TRUNCATE tenants, gmail_connections CASCADE")
    await pool.query(
      `INSERT INTO gmail_connections (tenant, mailbox, scopes, refresh_token_enc)
       VALUES ('acme', 'ap@acme.example', ARRAY['gmail.readonly'], 'ciphertext')`,
    )
    expect(await scan.listActiveTenants()).toEqual([
      { tenantId: "acme", mailbox: "ap@acme.example" },
    ])
    // Provisioned on the way out, so the cursor and the invoice rows have somewhere to live.
    expect(await scan.loadSyncState("acme")).toEqual({
      historyId: null,
      consecutiveFailures: 0,
      lastError: null,
    })
  })

  it("leaves out a revoked connection", async () => {
    await pool.query("TRUNCATE tenants, gmail_connections CASCADE")
    await pool.query(
      `INSERT INTO gmail_connections (tenant, mailbox, scopes, refresh_token_enc, revoked_at)
       VALUES ('gone', 'ap@gone.example', ARRAY['gmail.readonly'], NULL, now())`,
    )
    expect(await scan.listActiveTenants()).toEqual([])
  })

  it("saves the cursor and knows which messages it has already stored", async () => {
    expect(await scan.hasScannedMessage(TENANT, "msg-1")).toBe(false)
    await scan.recordScannedInvoice(TENANT, scanned())
    expect(await scan.hasScannedMessage(TENANT, "msg-1")).toBe(true)

    await scan.saveSyncState(TENANT, { historyId: "77", consecutiveFailures: 0, lastError: null })
    expect(await scan.loadSyncState(TENANT)).toEqual({
      historyId: "77",
      consecutiveFailures: 0,
      lastError: null,
    })

    await scan.saveSyncState(TENANT, { historyId: "77", consecutiveFailures: 2, lastError: "429" })
    const failed = (await store.syncState(TENANT))!
    expect(failed).toMatchObject({ historyId: "77", consecutiveFailures: 2, lastError: "429" })
    // A failed pass never leaves a lease behind for the next one to wait on.
    expect(failed.scanning).toBe(false)
  })
})
