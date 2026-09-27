import express from "express"
import type { AddressInfo } from "node:net"
import type { Pool } from "../../src/db/pool.js"
import { createPaylinkEventsRouter } from "../../src/routes/paylinkEvents.js"

/**
 * The real /paylink-events route on loopback, with the INSERT captured instead of stored: lets a
 * client suite post what its emitters actually send through the route's validation.
 */
export async function paylinkEventsServer() {
  const inserts: unknown[][] = []
  const pool = {
    query: async (_sql: string, params: unknown[]) => {
      inserts.push(params)
      return { rows: [] }
    },
  } as unknown as Pool
  const app = express()
  app.use(express.json())
  app.use("/paylink-events", createPaylinkEventsRouter(pool, "loopback-pepper-0123456789abcdef"))
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    inserts,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
