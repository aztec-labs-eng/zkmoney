import express from "express"
import type { AddressInfo } from "node:net"
import type { Pool } from "../../src/db/pool.js"
import { requireMetricsKey } from "../../src/metricsKey.js"
import type { PosthogEvent, PosthogForwarder } from "../../src/posthog/forwarder.js"
import { createEventsRouter } from "../../src/routes/events.js"

export interface StoredRow {
  event: string
  session_id: string | null
  platform: string | null
  payload: Record<string, unknown>
}

/**
 * The real /events route behind the ingest gate on loopback, with the INSERT and the PostHog copy
 * captured instead of sent: lets a client or proxy suite post through the deployed path.
 */
export async function eventsIngestServer(ingestKey: string) {
  const rows: StoredRow[] = []
  const captured: PosthogEvent[] = []
  const pool = {
    query: async (_sql: string, params: unknown[]) => {
      rows.push({
        event: params[0] as string,
        session_id: params[1] as string | null,
        platform: params[2] as string | null,
        payload: JSON.parse(params[5] as string),
      })
      return { rows: [] }
    },
  } as unknown as Pool
  const posthog = { capture: (event: PosthogEvent) => captured.push(event) }
  const app = express()
  app.use(express.json())
  app.use(
    "/v1/usage/events",
    requireMetricsKey(ingestKey),
    createEventsRouter(pool, posthog as unknown as PosthogForwarder),
  )
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return {
    /** The usage upstream, as the proxy's route table names it. */
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/usage`,
    rows,
    captured,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
