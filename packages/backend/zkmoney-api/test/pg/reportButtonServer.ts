import express from "express"
import pg from "pg"
import type { AddressInfo } from "node:net"
import { createErrorReportsRouter } from "../../src/routes/errorReports.js"
import { ErrorReportForwarder } from "../../src/posthog/errorReportForward.js"
import type { ExportedErrorReport } from "../../src/posthog/errorReportExport.js"

/** Local HTTP ingest and capture server for the web Report-button integration suite. */
export async function reportButtonServer() {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const captures: ExportedErrorReport[] = []
  let available = true
  const app = express()
  app.use(express.json())
  app.use("/usage/error-reports", createErrorReportsRouter(pool, "staging"))
  app.post("/batch/", (req, res) => {
    if (!available) {
      res.status(503).json({ status: 0 })
      return
    }
    captures.push(...req.body.batch)
    res.json({ status: "Ok" })
  })
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const job = () =>
    new ErrorReportForwarder(pool, { environment: "staging", host: url, apiKey: "test-only" })
  return {
    url: `${url}/usage`,
    captures,
    setAvailable(value: boolean) {
      available = value
    },
    flush: () => job().runOnce(),
    retry: () => pool.query("UPDATE error_reports SET posthog_next_attempt_at = now()"),
    rows: async () => (await pool.query("SELECT * FROM error_reports ORDER BY id")).rows,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await pool.end()
    },
  }
}
