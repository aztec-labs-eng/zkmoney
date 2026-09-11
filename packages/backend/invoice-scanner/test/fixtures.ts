import pg from "pg"

import type { DkimVerdict, ScannedInvoice } from "../src/mailCore.js"

export { withServer } from "./harness/withServer.js"

export const TENANT = "tenant-spilsbury"
export const MAILBOX = "ap@spilsbury.example"

export function testPool(): pg.Pool {
  return new pg.Pool({ connectionString: process.env.DATABASE_URL })
}

export async function truncateAll(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE tenants, tenant_sync_state, invoices, payee_history CASCADE")
}

/** The repaired-gateway case: the body hash only verified after the footer was undone. */
export const REPAIRED_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "harbourfreight.example",
  selector: "mail1",
  aligned: true,
  repair: { attempted: true, applied: "gateway-html-footer" },
}

export const CLEAN_PASS: DkimVerdict = {
  status: "pass",
  signingDomain: "github.com",
  selector: "s1",
  aligned: true,
  repair: { attempted: false, applied: null },
}

export function scanned(over: Partial<ScannedInvoice> = {}): ScannedInvoice {
  return {
    gmailMessageId: "msg-1",
    gmailThreadId: "thread-1",
    receivedAt: new Date("2026-09-01T09:00:00.000Z"),
    subject: "Your invoice is ready (#INV-2026-0527)",
    fromAddress: "billing@harbourfreight.example",
    dkim: REPAIRED_PASS,
    extraction: {
      payeeDomain: "harbourfreight.example",
      amount: { value: "744.00", currency: "GBP", margin: 4.2, candidates: 7 },
      reference: "INV-2026-0527",
      dueDate: "2026-10-01",
      payout: null,
    },
    provability: { level: "full", reasons: [] },
    ...over,
  }
}
