import { expect, it, vi } from "vitest"
import type { Pool } from "../src/db/pool.js"
import { ErrorReportForwarder } from "../src/posthog/errorReportForward.js"

it.each([
  ["42703", "42703"],
  ["ECONNRESET", "ECONNRESET"],
  ["alice@example.com\nprivate", "unknown"],
  ["A".repeat(41), "unknown"],
  [42703, "unknown"],
  [null, "unknown"],
  [undefined, "unknown"],
])("logs only a bounded failure code: %s", async (code, expected) => {
  const error = Object.assign(new Error("private report alice@example.com"), { code })
  const pool = { connect: vi.fn().mockRejectedValue(error) } as unknown as Pool
  const send = vi.fn<typeof fetch>()
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const job = new ErrorReportForwarder(
    pool,
    { environment: "staging", host: "https://posthog.invalid", apiKey: "test" },
    send,
  )
  try {
    job.start()
    await job.stop()
    expect(log).toHaveBeenCalledExactlyOnceWith(`[error-report-forward] run_failed (${expected})`)
    expect(send).not.toHaveBeenCalled()
  } finally {
    await job.stop()
    log.mockRestore()
  }
})
