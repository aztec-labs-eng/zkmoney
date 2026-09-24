import express from "express"
import pg from "pg"
import { readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { createApp } from "../../app.js"
import { createReportDatabase, psql, readerUrl, testDatabaseUrl } from "./provisioner.js"

export const reportEnvironments = ["staging", "production"] as const
export type ReportEnvironment = (typeof reportEnvironments)[number]

/** An event received by the local capture endpoint, with the environment of its project key. */
export interface CapturedEvent {
  environment: ReportEnvironment | undefined
  event: string
  uuid?: string
  distinct_id?: string
  timestamp?: string
  properties: Record<string, unknown>
}

const captureKeys: Record<ReportEnvironment, string> = {
  staging: "local-staging-capture-key",
  production: "local-production-capture-key",
}
const tiers: Record<ReportEnvironment, string> = { staging: "staging", production: "prod" }
// Both ingest apps share one per-IP report rate limit, so each environment has its own client IP.
const viewerAddresses: Record<ReportEnvironment, string> = {
  staging: "192.0.2.1",
  production: "192.0.2.2",
}
const metricsKey = "local-report-ingest-key-".repeat(3)
const reportExportEvent = "error_reported"
// Longer than the report export worker's 5-second interval.
const reportWorkerTickMs = 6_000
const contractFile = new URL("../../src/db/cloud-console-read-contract.v1.json", import.meta.url)
const contract = JSON.parse(readFileSync(contractFile, "utf8")) as {
  view: { name: string; columns: { name: string }[] }
}
/** Columns the provider read contract publishes through the restricted view. */
export const contractColumns = contract.view.columns.map((column) => column.name)
let instances = 0

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Starts real ingest apps for staging and production. Each app uses its own disposable database,
 * receives requests through a local replacement for the wallet proxy, and exports analytics to a
 * local PostHog capture endpoint.
 */
export async function reportButtonServer() {
  const disposable = process.env.ZKMONEY_API_TEST_DATABASE_URL
  if (!disposable || process.env.DATABASE_URL !== disposable) {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  const cleanup: (() => Promise<unknown>)[] = []
  const stop = async () => {
    const failures: unknown[] = []
    for (const step of cleanup.splice(0).reverse()) {
      try {
        await step()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, "Report fixture cleanup failed")
  }
  const listen = async (app: express.Express) => {
    const server = app.listen(0, "127.0.0.1")
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    await new Promise<void>((resolve) => server.once("listening", resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  const captures: {
    api_key: string
    batch: Omit<CapturedEvent, "environment">[]
  }[] = []
  const pools = {} as Record<ReportEnvironment, pg.Pool>
  const readers = {} as Record<ReportEnvironment, { role: string; password: string }>
  const databases = {} as Record<ReportEnvironment, string>
  const urls = {} as Record<ReportEnvironment, string>
  let lastReportAt = 0
  const savedEnv = new Map<string, string | undefined>()
  const setEnv = (name: string, value: string) => {
    if (!savedEnv.has(name)) savedEnv.set(name, process.env[name])
    process.env[name] = value
  }
  const instance = `${process.pid}_${++instances}`
  try {
    const captureApp = express()
    captureApp.use(express.json({ limit: "1mb" }))
    captureApp.post("/batch/", (req, res) => {
      captures.push(req.body)
      res.json({ status: "Ok" })
    })
    const captureUrl = await listen(captureApp)
    setEnv("METRICS_KEY", metricsKey)
    setEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
    setEnv("POSTHOG_PAYLINK_PEPPER", "local-posthog-pepper-".repeat(3))
    setEnv("POSTHOG_STAGING_API_KEY", captureKeys.staging)
    setEnv("POSTHOG_PRODUCTION_API_KEY", captureKeys.production)
    setEnv("POSTHOG_STAGING_HOST", captureUrl)
    setEnv("POSTHOG_PRODUCTION_HOST", captureUrl)
    for (const environment of reportEnvironments) {
      const database = `zkmoney_api_reports_${instance}_${environment}`
      // Roles are server-wide, so each fixture instance provisions its own reader logins.
      const reader = {
        role: `cloud-console-error-report-reader-${instance.replace("_", "-")}-${environment}`,
        password: `local-${environment}-reader-${instance}`,
      }
      cleanup.push(async () => {
        psql("postgres", "postgres", `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
        psql("postgres", "postgres", `DROP ROLE IF EXISTS "${reader.role}"`)
      })
      await createReportDatabase(database, { environment, ...reader })
      databases[environment] = database
      readers[environment] = reader
      const url = testDatabaseUrl(database)
      const pool = new pg.Pool({ connectionString: url })
      pools[environment] = pool
      cleanup.push(() => pool.end())
      // Older than the paylink export delay, so the paylink job exports it on its first run.
      await pool.query(
        `INSERT INTO paylink_events (paylink_pid, stage, flavor, amount_bucket, ts_hour)
         VALUES ('fixture-paylink-pid', 'created', 'direct', '<5',
                 date_trunc('hour', now() - interval '3 days'))`,
      )
      setEnv("DATABASE_URL", url)
      setEnv("OBSIDION_TIER", tiers[environment])
      const ingest = await createApp()
      cleanup.push(ingest.shutdown)
      const proxy = express()
      // Replaces the wallet proxy, which adds the server-side ingest key and the viewer address.
      proxy.use((req, _res, next) => {
        req.headers["x-metrics-key"] = metricsKey
        req.headers["x-forwarded-for"] = viewerAddresses[environment]
        if (req.method === "POST" && req.path === "/v1/usage/error-reports") {
          lastReportAt = Date.now()
        }
        next()
      })
      proxy.use(ingest.app)
      urls[environment] = (await listen(proxy)) + "/v1/usage"
      const usage = await fetch(urls[environment] + "/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          event: "onboarding_started",
          session_id: "analytics-fixture",
          platform: "web",
        }),
      })
      if (usage.status !== 204) throw new Error(`Fixture usage event failed: ${usage.status}`)
    }
  } catch (error) {
    await stop()
    throw error
  } finally {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  const exported = (): CapturedEvent[] =>
    captures.flatMap(({ api_key, batch }) =>
      batch.map((event) => ({
        ...event,
        environment: reportEnvironments.find((environment) => captureKeys[environment] === api_key),
      })),
    )
  /**
   * Runs `sql` as the restricted reader provisioned for `reader`, against the database of
   * `database` (by default the reader's own).
   */
  const readAs = async (reader: ReportEnvironment, sql: string, database = reader) => {
    const { role, password } = readers[reader]
    const client = new pg.Client({
      connectionString: readerUrl(role, password, databases[database]),
    })
    await client.connect()
    try {
      return (await client.query(sql)).rows
    } finally {
      await client.end()
    }
  }
  const reportExports = () => exported().filter((event) => event.event === reportExportEvent)
  /**
   * Waits one export worker interval after the last report request, so a running worker has
   * claimed every report before the caller asserts or shuts down.
   */
  const drain = () => sleep(lastReportAt + reportWorkerTickMs - Date.now())

  return {
    /** Ingest base URL per environment, as clients configure `VITE_ZKMONEY_API_URL`. */
    urls,
    /** Every event the capture endpoint received. */
    exported,
    /** Error-report copies; this list must stay empty once report forwarding is removed. */
    reportExports,
    /** Usage and delayed paylink copies, which remain after report forwarding is removed. */
    analyticsExports: () => exported().filter((event) => event.event !== reportExportEvent),
    /** Resolves with the report copy the running export worker sends for this stored report. */
    async waitForReportExport(environment: ReportEnvironment, reportUuid: string) {
      const deadline = Date.now() + reportWorkerTickMs * 2
      while (Date.now() < deadline) {
        const match = reportExports().find(
          (event) => event.environment === environment && event.properties.report_id === reportUuid,
        )
        if (match) return match
        await sleep(100)
      }
      throw new Error(`No ${environment} export arrived for report ${reportUuid}`)
    },
    /** Stored rows, read as the database administrator. */
    async rows(environment: ReportEnvironment) {
      return (await pools[environment].query("SELECT * FROM error_reports ORDER BY id")).rows
    },
    readAs,
    /** Rows the environment's restricted reader sees through the provider view. */
    visible: (environment: ReportEnvironment) =>
      readAs(environment, `SELECT * FROM ${contract.view.name} ORDER BY id`),
    drain,
    /** Drains, then shuts both apps down so their analytics forwarders flush. */
    async close() {
      await drain()
      await stop()
    },
  }
}
