import express from "express"
import pg from "pg"
import { randomBytes } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import type { AddressInfo } from "node:net"
import type { CloudConsoleSession } from "@obsidion/core/types"
import { createApp } from "../../app.js"
import { createConsoleApp, type AuditEvent } from "../../../cloud-console-api/src/server.js"
import { EnvironmentRegistry } from "../../../cloud-console-api/src/registry.js"
import {
  Sessions,
  SESSION_COOKIE,
  TRANSACTION_COOKIE,
} from "../../../cloud-console-api/src/auth/session.js"
import {
  fixtureOrigin,
  googleFixture,
  memoryTransactions,
} from "../../../cloud-console-api/test/authFixture.js"

const environments = ["staging", "production"] as const
export type ReportEnvironment = (typeof environments)[number]
const disposableUrl = "postgres://postgres:postgres@localhost:5436/zkmoney_api_test"
const metricsKey = "local-report-ingest-key-".repeat(3)
const cookie = (response: Response, name: string) => {
  const value = response.headers.getSetCookie().find((entry) => entry.startsWith(name + "="))
  if (!value) throw new Error(`Missing fixture cookie ${name}`)
  return value.split(";")[0]
}

/** Real ingest and console authorization with disposable databases and local identity/transport fixtures. */
export async function reportButtonServer() {
  if (process.env.DATABASE_URL !== disposableUrl) {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  const cleanup: (() => Promise<unknown>)[] = []
  const close = async () => {
    const failures: unknown[] = []
    for (const stop of cleanup.splice(0).reverse()) {
      try {
        await stop()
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
    batch: { event: string; properties: Record<string, unknown> }[]
  }[] = []
  const audit: AuditEvent[] = []
  const pools = {} as Record<ReportEnvironment, pg.Pool>
  const urls = {} as Record<ReportEnvironment, string>
  const secrets = {} as Record<ReportEnvironment, string>
  const savedEnv = new Map<string, string | undefined>()
  const setEnv = (name: string, value: string) => {
    if (!savedEnv.has(name)) savedEnv.set(name, process.env[name])
    process.env[name] = value
  }
  try {
    const captureApp = express()
    captureApp.use(express.json())
    captureApp.post("/batch/", (req, res) => {
      captures.push(req.body)
      res.json({ status: "Ok" })
    })
    const captureUrl = await listen(captureApp)
    setEnv("METRICS_KEY", metricsKey)
    setEnv("ANALYTICS_PEPPER", "local-analytics-pepper-".repeat(3))
    setEnv("POSTHOG_PAYLINK_PEPPER", "local-posthog-pepper-".repeat(3))
    setEnv("POSTHOG_STAGING_API_KEY", "local-staging-capture-key")
    setEnv("POSTHOG_PRODUCTION_API_KEY", "local-production-capture-key")
    setEnv("POSTHOG_STAGING_HOST", captureUrl)
    setEnv("POSTHOG_PRODUCTION_HOST", captureUrl)
    setEnv("ERROR_REPORT_RETENTION_ENABLED", "false")
    const admin = new pg.Pool({ connectionString: disposableUrl })
    cleanup.push(() => admin.end())
    await admin.query("CREATE DATABASE zkmoney_api_report_production")
    for (const environment of environments) {
      const database =
        environment === "staging" ? "zkmoney_api_test" : "zkmoney_api_report_production"
      const url = disposableUrl.replace(/zkmoney_api_test$/, database)
      const pool = new pg.Pool({ connectionString: url })
      pools[environment] = pool
      cleanup.push(() => pool.end())
      const migrations = new URL("../../src/db/migrations/", import.meta.url)
      for (const file of readdirSync(migrations)
        .filter((file) => file.endsWith(".sql"))
        .sort()) {
        await pool.query(readFileSync(new URL(file, migrations), "utf8"))
      }
      await pool.query("INSERT INTO cloud_console_policy VALUES (true, $1)", [environment])
      const role = `cloud-console-report-test-${environment}`
      await pool.query(`CREATE ROLE "${role}" LOGIN PASSWORD 'local-${environment}-reader'`)
      await pool.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC;
        GRANT USAGE ON SCHEMA public TO "${role}";
        GRANT SELECT ON cloud_console_error_reports TO "${role}"`)
      secrets[
        environment
      ] = `postgres://${role}:local-${environment}-reader@localhost:5436/${database}`
      await pool.query(
        "INSERT INTO error_reports (title, message, detail, report_environment) VALUES ($1, 'retained private diagnostics', 'retained detail', $2)",
        [`${environment} retained report`, environment],
      )
      setEnv("DATABASE_URL", url)
      setEnv("OBSIDION_TIER", environment === "production" ? "prod" : "staging")
      const ingest = await createApp()
      cleanup.push(ingest.shutdown)
      const proxy = express()
      // The deployed wallet proxy supplies this server-side key; the browser never receives it.
      proxy.use((req, _res, next) => {
        req.headers["x-metrics-key"] = metricsKey
        next()
      })
      proxy.use(ingest.app)
      urls[environment] = (await listen(proxy)) + "/v1/usage"
      const response = await fetch(urls[environment] + "/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          event: "onboarding_started",
          session_id: "analytics-fixture",
          platform: "web",
        }),
      })
      if (response.status !== 204) throw new Error("Fixture usage event failed")
    }
    const registry = new EnvironmentRegistry(
      environments.map((id) => ({
        id,
        label: id,
        enabled: true,
        reportEnvironment: id,
        region: "eu-west-2",
        parameter: `/fixture/${id}`,
      })),
      {
        async read(config) {
          return {
            version: "fixture",
            connectionString: secrets[config.id as ReportEnvironment],
            ca: "-----BEGIN CERTIFICATE-----",
          }
        },
      },
      randomBytes(32),
      () => {},
      // Disposable Docker Postgres has no TLS; this suite does not verify deployed certificate handling.
      (config) => new pg.Pool({ ...config, ssl: false }),
    )
    cleanup.push(() => registry.close())
    const fixture = await googleFixture()
    const consoleUrl = await listen(
      createConsoleApp({
        origin: fixtureOrigin,
        sessions: new Sessions(fixtureOrigin, [{ id: "fixture", key: randomBytes(32) }]),
        login: fixture.login,
        transactions: memoryTransactions(),
        registry,
        audit: (entry) => audit.push(entry),
      }),
    )
    const request = (path: string, options?: RequestInit) =>
      fetch(consoleUrl + path, { redirect: "manual", ...options })
    const start = await request("/auth/google")
    const callback = fixture.authorize(start.headers.get("location")!)
    const signedIn = await request(callback, {
      headers: { cookie: cookie(start, TRANSACTION_COOKIE) },
    })
    if (signedIn.status !== 302) throw new Error("Fixture Google authorization failed")
    const sessionCookie = cookie(signedIn, SESSION_COOKIE)
    const response = await request("/api/v1/session", { headers: { cookie: sessionCookie } })
    const session = (await response.json()) as CloudConsoleSession
    return {
      urls,
      captures,
      audit,
      session,
      async rows(environment: ReportEnvironment) {
        return (await pools[environment].query("SELECT * FROM error_reports ORDER BY id")).rows
      },
      read(
        environment: ReportEnvironment,
        suffix: string,
        options: RequestInit = {},
        authenticated = true,
      ) {
        return request(`/api/v1/environments/${environment}/sources/error-reports/${suffix}`, {
          ...options,
          headers: {
            ...(authenticated
              ? {
                  "cookie": sessionCookie,
                  "origin": fixtureOrigin,
                  "x-csrf-token": session.csrfToken,
                }
              : {}),
            "content-type": "application/json",
            ...options.headers,
          },
        })
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
