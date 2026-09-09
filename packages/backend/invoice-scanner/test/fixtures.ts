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
  signingDomain: "elevate.uk",
  selector: "trustifi1",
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
    subject: "You have a new invoice (#SINTN0080527)",
    fromAddress: "billing@elevate.uk",
    dkim: REPAIRED_PASS,
    extraction: {
      payeeDomain: "elevate.uk",
      amount: { value: "760.80", currency: "GBP", margin: 4.2, candidates: 7 },
      reference: "SINTN0080527",
      dueDate: "2026-10-01",
      payout: null,
    },
    ...over,
  }
}
