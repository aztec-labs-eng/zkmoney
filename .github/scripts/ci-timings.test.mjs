import assert from "node:assert/strict"
import { test } from "node:test"
import { summarize } from "./ci-timings.mjs"

const job = (conclusion, seconds, queue = 0) => ({
  name: "E2E",
  status: "completed",
  conclusion,
  created_at: new Date(0).toISOString(),
  started_at: new Date(queue * 1000).toISOString(),
  completed_at: new Date((queue + seconds) * 1000).toISOString(),
})

test("queue and execution remain separate, including failures and cancellations", () => {
  const result = summarize([
    { jobs: [job("success", 10, 100), job("failure", 30, 20)] },
    { jobs: [job("cancelled", 50, 40), job("skipped", 0), { status: "queued" }] },
  ])
  assert.deepEqual(result, [
    {
      name: "E2E",
      samples: 3,
      failures: 1,
      cancellations: 1,
      medianQueueSeconds: 40,
      medianExecutionSeconds: 30,
      maxExecutionSeconds: 50,
    },
  ])
})

test("even samples use both middle values and empty samples stay empty", () => {
  assert.equal(
    summarize([{ jobs: [job("success", 10), job("success", 20)] }])[0].medianExecutionSeconds,
    15,
  )
  assert.deepEqual(summarize([]), [])
})
