/**
 * Error reports for Sentry. The browser never talks to Sentry: a report arrives on this service's
 * own route, and what leaves is rebuilt here from scrubbed text and checked values. No address, user
 * agent, URL or cookie is sent, and Sentry is told not to record the address of this service either.
 */

import { randomUUID } from "node:crypto"
import { scrubErrorText } from "@obsidion/core/errors"
import { APP_VERSION_PATTERN } from "./appVersion.js"
import type { PasskeyReportDiagnostics } from "./routes/errorReports.js"
import { FORWARDED_DISTINCT_ID } from "./routes/events.js"

/** The US region only, so no other host can receive a report. */
const US_DSN = /^https:\/\/[0-9a-f]{32}@(o\d+\.ingest\.us\.sentry\.io)\/(\d+)$/
const SEND_TIMEOUT_MS = 5_000

/** A wallet script's path. A frame from anywhere else arrives as, or becomes, `[external]`. */
const SCRIPT_PATH = /^\/[\w./+-]{1,200}\.[cm]?[jt]sx?$/
const EXTERNAL = "[external]"

const ERROR_TYPE = /^[A-Za-z_$][\w$.]{0,63}$/
const LABEL = /^[\w:.+-]{1,64}$/

export interface ReportFrame {
  filename: string
  function?: string
  lineno?: number
  colno?: number
}

export interface DeliveredReport {
  title: string
  message: string
  type?: string
  /** Oldest call first, as Sentry orders them. */
  frames?: ReportFrame[]
  context?: string
  session_id?: string
  platform?: string
  app_version?: string
  /** The report's device description, already held to its closed vocabulary. */
  env?: Record<string, string | number>
  /** The passkey snapshot, already held to its schema. */
  diagnostics?: PasskeyReportDiagnostics
}

export type ReportDelivery = (
  report: DeliveredReport,
  environment: "staging" | "production",
) => Promise<boolean>

const shaped = (shape: RegExp, value: string | undefined) =>
  value && shape.test(value) ? value : undefined

/** A name the wallet's code wrote: its shape, and nothing a scrub rule would replace. */
const named = (shape: RegExp, value: string | undefined) =>
  value && scrubErrorText(value) === value ? shaped(shape, value) : undefined

/** The snapshot as a Sentry context: without the user agent, and with the browser's message scrubbed. */
function passkeyContext(diagnostics: PasskeyReportDiagnostics) {
  const { userAgent: _userAgent, ...device } = diagnostics.device
  const { error } = diagnostics.outcome
  return {
    ...diagnostics,
    device,
    outcome: {
      ...diagnostics.outcome,
      error: error && {
        name: error.name,
        message: error.message === undefined ? undefined : scrubErrorText(error.message),
      },
    },
  }
}

/** The event Sentry stores for a report. Every value is scrubbed text or matches a fixed shape. */
function sentryEvent(report: DeliveredReport, environment: "staging" | "production") {
  const sessionId = shaped(FORWARDED_DISTINCT_ID, report.session_id)
  const frames = report.frames?.map((frame) =>
    SCRIPT_PATH.test(frame.filename)
      ? {
          filename: frame.filename,
          function: frame.function ? scrubErrorText(frame.function) : undefined,
          lineno: frame.lineno,
          colno: frame.colno,
          in_app: true,
        }
      : { filename: EXTERNAL, in_app: false },
  )
  return {
    event_id: randomUUID().replaceAll("-", ""),
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment,
    release: shaped(APP_VERSION_PATTERN, report.app_version),
    // Without this Sentry records the sender's address on a JavaScript event.
    sdk: { name: "zkmoney-api", version: "1", settings: { infer_ip: "never" } },
    user: sessionId ? { id: sessionId } : undefined,
    tags: {
      "title": scrubErrorText(report.title),
      "context": named(LABEL, report.context),
      "client": named(LABEL, report.platform),
      // Under `env.`, clear of the `os` and `browser` tags Sentry derives itself.
      ...Object.fromEntries(
        Object.entries(report.env ?? {}).map(([key, value]) => [`env.${key}`, String(value)]),
      ),
      "passkey.reference": report.diagnostics?.reference,
    },
    contexts: report.diagnostics ? { passkey: passkeyContext(report.diagnostics) } : undefined,
    exception: {
      values: [
        {
          type: named(ERROR_TYPE, report.type) ?? "Error",
          value: scrubErrorText(report.message),
          stacktrace: frames?.length ? { frames } : undefined,
        },
      ],
    },
  }
}

/** Sends reports to the Sentry project `SENTRY_DSN` names. Null when it is unset. */
export function sentryDelivery(
  env: NodeJS.ProcessEnv = process.env,
  send: typeof fetch = fetch,
): ReportDelivery | null {
  const dsn = env.SENTRY_DSN?.trim()
  if (!dsn) return null
  const [, host, project] = US_DSN.exec(dsn) ?? []
  if (!host) {
    throw new Error(
      "SENTRY_DSN must be a US-region DSN: https://<key>@o<org>.ingest.us.sentry.io/<project>",
    )
  }
  const endpoint = `https://${host}/api/${project}/envelope/`
  return async (report, environment) => {
    const event = sentryEvent(report, environment)
    // The envelope names the DSN, which is all the authentication Sentry needs.
    const envelope = [
      { event_id: event.event_id, sent_at: new Date().toISOString(), dsn },
      { type: "event" },
      event,
    ]
    try {
      const res = await send(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-sentry-envelope" },
        body: envelope.map((line) => JSON.stringify(line)).join("\n"),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      if (!res.ok) console.error("[error-reports] sentry refused a report:", res.status)
      return res.ok
    } catch (err) {
      // Never the report: only what failed.
      console.error("[error-reports] sentry unreachable:", err instanceof Error ? err.name : err)
      return false
    }
  }
}
