import { describe, expect, it } from "vitest"
import { GmailApiError, HistoryExpiredError } from "../src/gmail/errors.js"
import { readMessage, runTenantScan, scanTenant } from "../src/scan/scanner.js"
import { createMailboxScanner } from "../src/scan/mailboxScanner.js"
import {
  config,
  extraction,
  fakeMail,
  fakeReader,
  fakeStore,
  passing,
  rawMessage,
  recorder,
  unaligned,
} from "./harness/scan.js"

const input = { tenantId: "tenant-1", mailbox: "ap@business.example" }
const ref = (id: string) => ({ id, threadId: `t-${id}` })
const historyMessage = (id: string, labelIds = ["INBOX"]) => ({ id, threadId: `t-${id}`, labelIds })

describe("readMessage — provability", () => {
  it("files the triage beside the extraction", async () => {
    const provability = {
      level: "partial" as const,
      reasons: ["the figure is printed without a currency mark the leaves can read"],
    }
    const read = await readMessage(fakeMail({ provability }), rawMessage("m1"), 0)
    expect(read.invoice?.provability).toEqual(provability)
  })

  it("does not triage a message that is not an invoice", async () => {
    const read = await readMessage(fakeMail({ extract: () => null }), rawMessage("m1"), 0)
    expect(read.invoice).toBeNull()
  })
})

describe("scanTenant — mode selection", () => {
  it("scans incrementally when a cursor exists and never lists the mailbox", async () => {
    const { reader, fetched } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
      candidates: { refs: [ref("never")], truncated: false },
    })
    const { store, recorded } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(outcome.mode).toBe("incremental")
    expect(fetched).toEqual(["m1"])
    expect(recorded).toHaveLength(1)
    expect(outcome.historyId).toBe("1200")
    expect(outcome.historyAdvanced).toBe(true)
  })

  it("takes the cursor before listing on a full scan, so nothing that arrives during it is lost", async () => {
    const order: string[] = []
    const { reader } = fakeReader({ candidates: { refs: [ref("m1")], truncated: false } })
    const instrumented = {
      ...reader,
      getProfile: async () => {
        order.push("profile")
        return reader.getProfile()
      },
      listCandidates: async (p: Parameters<typeof reader.listCandidates>[0]) => {
        order.push("list")
        return reader.listCandidates(p)
      },
    }
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: null },
      {
        reader: instrumented,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(order).toEqual(["profile", "list"])
    expect(outcome.mode).toBe("full")
    expect(outcome.historyId).toBe("1000")
  })

  it("falls back to a bounded full scan when the cursor has expired", async () => {
    const { reader, fetched } = fakeReader({
      history: () => {
        throw new HistoryExpiredError("1000")
      },
      candidates: { refs: [ref("m1"), ref("m2")], truncated: false },
    })
    const { store } = fakeStore()
    const report = recorder()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
        report,
      },
    )

    expect(outcome.mode).toBe("full")
    expect(fetched).toEqual(["m1", "m2"])
    expect(report.events).toContainEqual(
      expect.objectContaining({ event: "scan.fallback", reason: "history-expired" }),
    )
  })

  it("passes the configured query through to the list", async () => {
    let seen: string | undefined
    const { reader } = fakeReader({ candidates: { refs: [], truncated: false } })
    const { store } = fakeStore()

    await scanTenant(
      { ...input, sinceHistoryId: null },
      {
        reader: {
          ...reader,
          listCandidates: async (p) => {
            seen = p.query
            return { refs: [], truncated: false }
          },
        },
        mail: fakeMail(),
        store,
        config: config({ query: "subject:remittance" }),
      },
    )

    expect(seen).toBe("subject:remittance")
  })
})

describe("scanTenant — candidate filtering", () => {
  it("drops a message whose labels disqualify it, without fetching the body", async () => {
    const { reader, fetched } = fakeReader({
      history: {
        added: [
          historyMessage("keep"),
          historyMessage("draft", ["DRAFT"]),
          historyMessage("spam", ["SPAM"]),
        ],
        historyId: "1200",
        truncated: false,
      },
    })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(fetched).toEqual(["keep"])
    expect(outcome.counts.listed).toBe(1)
  })
})

describe("scanTenant — idempotency", () => {
  it("skips a message that already has a row instead of refetching its body", async () => {
    const { reader, fetched } = fakeReader({
      history: {
        added: [historyMessage("old"), historyMessage("new")],
        historyId: "1200",
        truncated: false,
      },
    })
    const { store, recorded } = fakeStore({ known: ["old"] })

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(fetched).toEqual(["new"])
    expect(outcome.counts.skipped).toBe(1)
    expect(recorded.map((r) => r.gmailMessageId)).toEqual(["new"])
  })

  it("records one row per message across two scans of the same window", async () => {
    const script = {
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    }
    const { store, recorded } = fakeStore()
    const deps = { mail: fakeMail(), store, config: config() }

    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      { ...deps, reader: fakeReader(script).reader },
    )
    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      { ...deps, reader: fakeReader(script).reader },
    )

    expect(recorded).toHaveLength(1)
  })

  it("refetches a known message when a re-classification is asked for", async () => {
    const { reader, fetched } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store } = fakeStore({ known: ["m1"] })

    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config({ rescanKnown: true }),
      },
    )

    expect(fetched).toEqual(["m1"])
  })
})

describe("scanTenant — what it stores", () => {
  it("stores an invoice whose DKIM did not verify, flagged rather than dropped", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store, recorded } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ dkim: () => unaligned() }),
        store,
        config: config(),
      },
    )

    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.dkim).toMatchObject({ status: "pass", aligned: false })
    expect(outcome.counts.unverified).toBe(1)
    expect(outcome.counts.invoices).toBe(0)
  })

  it("stores an invoice whose total went unread, and does not invent one", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store, recorded } = fakeStore()

    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ extract: () => extraction(null) }),
        store,
        config: config(),
      },
    )

    expect(recorded[0]?.extraction.amount).toBeNull()
  })

  it("keeps the amount an exact decimal string all the way to the store", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store, recorded } = fakeStore()

    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ extract: () => extraction("744.00") }),
        store,
        config: config(),
      },
    )

    expect(recorded[0]?.extraction.amount?.value).toBe("744.00")
  })

  it("orders on Gmail's receipt time, not the sender's Date header", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
      raw: (id) => rawMessage(id, { internalDate: "1725000000000" }),
    })
    const { store, recorded } = fakeStore()

    await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(recorded[0]?.receivedAt.getTime()).toBe(1_725_000_000_000)
  })

  it("does not store a message that is not an invoice", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store, recorded } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ extract: () => null }),
        store,
        config: config(),
      },
    )

    expect(recorded).toEqual([])
    expect(outcome.counts.notInvoices).toBe(1)
  })

  it("counts a repair, because every message from the target gateway needs one", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ repairApplied: "trustifi-footer" }),
        store,
        config: config(),
      },
    )

    expect(outcome.counts.repaired).toBe(1)
    expect(outcome.counts.invoices).toBe(1)
  })
})

describe("scanTenant — when the cursor moves", () => {
  it("holds the cursor when an incremental walk was truncated", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: true },
    })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(outcome.historyAdvanced).toBe(false)
    expect(outcome.historyId).toBe("1000")
  })

  it("advances after a truncated FULL scan, whose bound is a policy not a gap", async () => {
    const { reader } = fakeReader({ candidates: { refs: [ref("m1")], truncated: true } })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: null },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(outcome.historyAdvanced).toBe(true)
    expect(outcome.historyId).toBe("1000")
  })

  it("holds the cursor when a body could not be fetched", async () => {
    const { reader } = fakeReader({
      history: {
        added: [historyMessage("m1"), historyMessage("m2")],
        historyId: "1200",
        truncated: false,
      },
      raw: (id) => {
        if (id === "m1") throw new GmailApiError(503, "backend error")
        return rawMessage(id)
      },
    })
    const { store, recorded } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    // The rest of the window is still processed; only the cursor waits.
    expect(recorded.map((r) => r.gmailMessageId)).toEqual(["m2"])
    expect(outcome.counts.fetchFailures).toBe(1)
    expect(outcome.historyAdvanced).toBe(false)
  })

  it("advances past a message mail-core cannot read, which would stall the mailbox forever", async () => {
    const { reader } = fakeReader({
      history: {
        added: [historyMessage("bad"), historyMessage("good")],
        historyId: "1200",
        truncated: false,
      },
    })
    const { store, recorded } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail({ throwOn: (raw) => new TextDecoder().decode(raw).includes("bad") }),
        store,
        config: config(),
      },
    )

    expect(outcome.counts.contentFailures).toBe(1)
    expect(recorded.map((r) => r.gmailMessageId)).toEqual(["good"])
    expect(outcome.historyAdvanced).toBe(true)
    expect(outcome.failures).toEqual([
      { messageId: "bad", kind: "content", error: "unreadable mime" },
    ])
  })

  it("does not move a cursor that did not change", async () => {
    const { reader } = fakeReader({ history: { added: [], historyId: "1000", truncated: false } })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
      },
    )

    expect(outcome.historyAdvanced).toBe(false)
    expect(outcome.historyId).toBe("1000")
  })
})

describe("scanTenant — giving up on a tenant", () => {
  it("stops the cycle on a revoked grant instead of spending quota per message", async () => {
    const { reader, fetched } = fakeReader({
      history: {
        added: [historyMessage("m1"), historyMessage("m2"), historyMessage("m3")],
        historyId: "1200",
        truncated: false,
      },
      raw: () => {
        throw new GmailApiError(403, "insufficient permissions", {
          reason: "insufficientPermissions",
        })
      },
    })
    const { store } = fakeStore()
    const report = recorder()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config(),
        report,
      },
    )

    expect(fetched).toEqual(["m1"])
    expect(outcome.historyAdvanced).toBe(false)
    expect(report.events).toContainEqual(expect.objectContaining({ event: "scan.aborted" }))
  })

  it("bounds the failures it reports", async () => {
    const added = Array.from({ length: 30 }, (_, i) => historyMessage(`m${i}`))
    const { reader } = fakeReader({
      history: { added, historyId: "1200", truncated: false },
      raw: () => {
        throw new GmailApiError(503, "backend error")
      },
    })
    const { store } = fakeStore()

    const outcome = await scanTenant(
      { ...input, sinceHistoryId: "1000" },
      {
        reader,
        mail: fakeMail(),
        store,
        config: config({ maxFailuresReported: 5 }),
      },
    )

    expect(outcome.counts.fetchFailures).toBe(30)
    expect(outcome.failures).toHaveLength(5)
  })
})

describe("runTenantScan — sync state", () => {
  it("stores the advanced cursor and clears the failure streak", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store, states } = fakeStore({
      state: { historyId: "1000", consecutiveFailures: 2, lastError: "earlier" },
    })

    await runTenantScan(input, { reader, mail: fakeMail(), store, config: config() })

    expect(states.get("tenant-1")).toEqual({
      historyId: "1200",
      consecutiveFailures: 0,
      lastError: null,
    })
  })

  it("counts a failed cycle and reports a tenant that has stopped moving", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
      raw: () => {
        throw new GmailApiError(503, "backend error")
      },
    })
    const { store, states } = fakeStore({
      state: { historyId: "1000", consecutiveFailures: 2, lastError: "earlier" },
    })
    const report = recorder()

    await runTenantScan(input, {
      reader,
      mail: fakeMail(),
      store,
      config: config({ stuckAfterFailures: 3 }),
      report,
    })

    expect(states.get("tenant-1")).toMatchObject({ historyId: "1000", consecutiveFailures: 3 })
    expect(report.events).toContainEqual(
      expect.objectContaining({ event: "scan.stuck", consecutiveFailures: 3 }),
    )
  })

  it("leaves the cursor where it was when the whole cycle threw", async () => {
    const { reader } = fakeReader({})
    const { store, states } = fakeStore({
      state: { historyId: "1000", consecutiveFailures: 0, lastError: null },
    })

    await expect(
      runTenantScan(input, {
        reader: {
          ...reader,
          historySince: async () => {
            throw new Error("network down")
          },
        },
        mail: fakeMail(),
        store,
        config: config(),
      }),
    ).rejects.toThrow("network down")

    expect(states.get("tenant-1")).toEqual({
      historyId: "1000",
      consecutiveFailures: 1,
      lastError: "network down",
    })
  })

  it("starts a first-sight tenant on a full scan", async () => {
    const { reader } = fakeReader({ candidates: { refs: [ref("m1")], truncated: false } })
    const { store, states } = fakeStore()

    const outcome = await runTenantScan(input, {
      reader,
      mail: fakeMail(),
      store,
      config: config(),
    })

    expect(outcome.mode).toBe("full")
    expect(states.get("tenant-1")?.historyId).toBe("1000")
  })
})

describe("createMailboxScanner", () => {
  it("answers with the invoices and the cursor to store", async () => {
    const { reader } = fakeReader({
      history: { added: [historyMessage("m1")], historyId: "1200", truncated: false },
    })
    const { store } = fakeStore()

    const result = await createMailboxScanner({
      reader,
      mail: fakeMail(),
      store,
      config: config(),
    }).scan({ ...input, sinceHistoryId: "1000" })

    expect(result.historyId).toBe("1200")
    expect(result.invoices).toHaveLength(1)
    expect(result.invoices[0]?.extraction.amount?.value).toBe("744.00")
  })

  it("throws when a first scan produced no cursor, as the seam requires", async () => {
    const { reader } = fakeReader({
      candidates: { refs: [ref("m1")], truncated: false },
      raw: () => {
        throw new GmailApiError(503, "backend error")
      },
    })
    const { store } = fakeStore()

    await expect(
      createMailboxScanner({ reader, mail: fakeMail(), store, config: config() }).scan({
        ...input,
        sinceHistoryId: null,
      }),
    ).rejects.toThrow(/no cursor/)
  })
})
