import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineReply } from "@obsidion/mobile-engine/protocol"
import { createReports } from "../../../src/logic/report/report.ts"

const FAILED = { code: "tx.failed", report: "r-1" }
const TITLE = "The payment didn't go through."

/** Reports whose `sendReport` the test answers, with every request it made. */
function reportsAnswering(...replies: EngineReply<"sendReport">[]) {
  const sent: unknown[] = []
  const reports = createReports(async (params) => {
    sent.push(params)
    return replies.shift() ?? { ok: true, value: true }
  })
  return { reports, sent }
}

test("Report sends the failure's id under the words the app showed, and reads Sent once taken", async () => {
  const { reports, sent } = reportsAnswering({ ok: true, value: true })
  const seen: string[] = []
  reports.subscribe(() => seen.push(reports.status("r-1")))
  assert.equal(reports.status("r-1"), "ready")
  await reports.send(FAILED, TITLE)
  assert.deepEqual(sent, [{ failure: "r-1", title: TITLE }])
  assert.deepEqual(seen, ["sending", "sent"])
})

test("a report zk.money did not take, or the page could not send, reads unsent", async () => {
  const { reports } = reportsAnswering(
    { ok: true, value: false },
    { ok: false, failure: { code: "wallet.notReady" } },
  )
  await reports.send(FAILED, TITLE)
  await reports.send({ code: "tx.failed", report: "r-2" }, TITLE)
  assert.equal(reports.status("r-1"), "unsent")
  assert.equal(reports.status("r-2"), "unsent")
})

test("each failure goes once, while its report is on its way and after, whatever came of it", async () => {
  const { reports, sent } = reportsAnswering({ ok: true, value: false })
  const first = reports.send(FAILED, TITLE)
  await reports.send(FAILED, TITLE)
  await first
  await reports.send(FAILED, "Another title")
  assert.equal(sent.length, 1)
  assert.equal(reports.status("r-1"), "unsent")
})

test("a failure that is no fault to report sends nothing", async () => {
  const { reports, sent } = reportsAnswering()
  await reports.send({ code: "passkey.none" }, "There's no zk.money passkey on this phone.")
  assert.deepEqual(sent, [])
})

test("another failure has its own report", async () => {
  const { reports, sent } = reportsAnswering()
  await reports.send(FAILED, TITLE)
  assert.equal(reports.status("r-2"), "ready")
  await reports.send({ code: "tx.failed", report: "r-2" }, TITLE)
  assert.equal(sent.length, 2)
})
