import assert from "node:assert/strict"
import { test } from "node:test"

import { request } from "../src/http.mjs"
import { checkResponse, encodeLogs } from "../src/otlp.mjs"

const record = {
  event: "ci.run",
  workflow: "CI",
  conclusion: "success",
  branch_class: "pr",
  run_id: 1,
  completed_at: "2026-10-25T00:19:09Z",
}

test("a record encodes to a deterministic OTLP log record", () => {
  const a = encodeLogs([record], { repo: "o/r" })
  const b = encodeLogs([{ ...record }], { repo: "o/r" })
  assert.deepEqual(a, b)
  const [rec] = a.resourceLogs[0].scopeLogs[0].logRecords
  assert.equal(rec.timeUnixNano, `${Date.parse(record.completed_at)}000000`)
  assert.equal(rec.observedTimeUnixNano, undefined)
  assert.deepEqual(JSON.parse(rec.body.stringValue), record)
  assert.deepEqual(
    rec.attributes.map((x) => x.key),
    ["ci.event", "ci.workflow", "ci.conclusion", "ci.branch_class"],
  )
  const res = a.resourceLogs[0].resource.attributes.find((x) => x.key === "vcs.repository.name")
  assert.equal(res.value.stringValue, "o/r")
})

test("the response check accepts only full success", () => {
  checkResponse(200, "")
  checkResponse(200, "{}")
  checkResponse(200, JSON.stringify({ partialSuccess: {} }))
  assert.throws(
    () =>
      checkResponse(
        200,
        JSON.stringify({ partialSuccess: { rejectedLogRecords: "2", errorMessage: "bad" } }),
      ),
    /rejected 2/,
  )
  assert.throws(() => checkResponse(401, "unauthorized"), /401/)
  assert.throws(() => checkResponse(200, "<html>"), /not JSON/)
})

test("requests retry rate limits and server errors, not client errors", async () => {
  const replies = (codes) => {
    const calls = []
    const fetchImpl = async (url) => {
      calls.push(url)
      const status = codes.shift()
      return new Response("", { status, headers: status === 429 ? { "retry-after": "0" } : {} })
    }
    return { calls, fetchImpl }
  }
  const ok = replies([429, 200])
  assert.equal((await request("u", {}, { fetchImpl: ok.fetchImpl, attempts: 2 })).status, 200)
  assert.equal(ok.calls.length, 2)
  const denied = replies([401])
  assert.equal((await request("u", {}, { fetchImpl: denied.fetchImpl })).status, 401)
  assert.equal(denied.calls.length, 1)
})
