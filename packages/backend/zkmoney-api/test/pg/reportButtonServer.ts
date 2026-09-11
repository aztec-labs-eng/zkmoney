import express from "express"
import pg from "pg"
import type { AddressInfo } from "node:net"
import { createErrorReportsRouter } from "../../src/routes/errorReports.js"

/** Local HTTP ingest server for the web Report-button integration suite. */
export async function reportButtonServer() {
  if (process.env.DATABASE_URL !== "postgres://postgres:postgres@localhost:5436/zkmoney_api_test") {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const app = express()
  app.use(express.json())
  app.use("/usage/error-reports", createErrorReportsRouter(pool, "staging"))
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: `${url}/usage`,
    rows: async () => (await pool.query("SELECT * FROM error_reports ORDER BY id")).rows,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await pool.end()
    },
  }
}
