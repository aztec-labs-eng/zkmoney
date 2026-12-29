/**
 * zkmoney-api's usage ingest, which every front posts its analytics and error reports to: the wire
 * shapes, the two ids derived from the device's base id, and the consent gate. A front builds one
 * `Usage` from where it posts and what it is, and keeps its own events, props and words.
 */
import { sha256 } from "@noble/hashes/sha2"
import {
  bestEffort,
  bestEffortSync,
  diagnosticText,
  scrubErrorText,
  WalletError,
} from "@obsidion/core/errors"
import type { DeviceStash, TelemetryProps } from "../page/page"
import type { PaylinkLifecycleEvent } from "../paylinks/paylinkAnalytics"

/** Where a front's usage goes, and how it names itself there. */
export interface UsageTarget {
  /** The ingest's base URL, without a trailing slash. Absent (dev, e2e), nothing is sent. */
  url: string | undefined
  /** The front that sends a consented event or a report: `web`, `ios` or `android`. */
  platform: string
  /** The front an identifier-free event goes under: `web-signup` on the web. */
  signupPlatform: string
  /** The build's version, so a funnel regression can be pinned to a release. */
  appVersion: string
}

/** A failure the user reports. */
export interface UsageReport {
  title: string
  /** Sent when there is no `error`; with one, the error's own code or message goes. */
  message: string
  /**
   * The error a report describes. It sends its name, code, scrubbed message and frames, then the
   * name, scrubbed message and frames of each error it wraps, up to five.
   */
  error?: Error
  /** The step that failed, such as `deposit:send`. */
  context?: string
  /** The device description the front adds, which zkmoney-api checks on its own. */
  env?: unknown
  /**
   * A passkey sheet's diagnostic snapshot, sent as it is: zkmoney-api holds it to its own schema
   * and drops it whole when it does not fit.
   */
  diagnostics?: unknown
  /** The origin of the front's own scripts: a frame from anywhere else says only `[external]`. */
  origin: string
}

export interface UsageDeps {
  target: UsageTarget
  /** False whatever the consent: the web's demo mode, whose fixtures are no real use. */
  live(): boolean
  /** The device's base metrics id ({@link deviceBaseId}). It never goes on the wire. */
  baseId(): string
}

/** A front's sends to zkmoney-api. */
export interface Usage {
  /**
   * Opt-in consent gate. Fails closed: until the front binds the getter AND the user has granted
   * consent, no consented event leaves the device. Two things do not pass through it: a signup
   * event, which carries no identifier, and a report the user submits by hand, which is its own
   * consent.
   */
  bindConsent(granted: () => boolean): void
  /** Whether a consented event would be sent now. */
  enabled(): boolean
  /**
   * Anonymous per-device analytics id: the base id's `sid` derivation. Stable as long as the base
   * persists, never derived from account material, UUID-shaped so the `session_id` wire field and
   * server schema are untouched.
   */
  sessionId(): string
  /**
   * Separate wire id for error reports, so a report carries no key to the analytics history. Reports
   * bypass the analytics consent gate and may quote raw tags or addresses in free text: under the
   * analytics id, one report would de-anonymize the device's entire event stream. Domain separation
   * means the server can't derive one id from the other, so reports correlate with each other and
   * not with `/events` rows by id. A report's context, time and device description can still match
   * it to a device's events; internal-docs/analytics/dashboards.md says how far.
   */
  reportId(): string
  /**
   * Fire-and-forget POST to the events table, consent-gated, under the session id. Explicit
   * allowlisted events only: no autocapture, no identify.
   */
  event(event: string, props?: TelemetryProps): void
  /**
   * An event sent whatever the consent answer, on the footing the signup pings have always used: no
   * session id, no cookie, and no consent answer consulted. The build version rides along and the
   * API keeps it off the export.
   */
  signupEvent(event: string, props?: TelemetryProps): void
  /**
   * Paylink events take their own route: `event` posts to /events, whose lenient table has no
   * peppered pid column, so a paylink hash landing there would be chain-joinable. No session id:
   * the pid is the only join, deliberately.
   */
  paylinkEvent(event: PaylinkLifecycleEvent): void
  /**
   * POSTs the report to /error-reports, which stores it or passes it on to Sentry. The text is
   * scrubbed here, so no raw message leaves the device, and the stack goes as frames of the front's
   * own scripts. The parser loads on this call: nothing of Sentry's runs before it. Consent is the
   * user's Report tap, NOT the analytics consent gate. Resolves whether the API accepted it. A front
   * that is not live stubs a success without posting: fixture errors are not real reports.
   */
  report(report: UsageReport): Promise<boolean>
}

/** Where a device's base id is kept. */
export const BASE_ID_KEY = "zkm_bid"

const SID_DOMAIN = "zkm.sid.v1"
const RID_DOMAIN = "zkm.rid.v1"

/**
 * A simple request's body type, so a cross-origin post never preflights: the mobile app's page posts
 * to the usage proxy from its own origin, and the proxy answers POST only. zkmoney-api reads it as JSON.
 */
const BODY_TYPE = { "content-type": "text/plain" }

/**
 * SHA-256(`domain:base`) rendered as a UUID, so the wire shape matches the `session_id` strings the
 * backend and PostHog store. The derivation is a public contract (support tooling recomputes it
 * from a user-revealed base id, ULT-741), pinned against drift by test vectors.
 */
export function deriveId(domain: string, base: string): string {
  const bytes = sha256(new TextEncoder().encode(`${domain}:${base}`)).slice(0, 16)
  // RFC 9562 §4.2 version/variant bits, as crypto.randomUUID() sets them: derived ids stay
  // indistinguishable from random v4 UUIDs and valid under any strict uuid parsing downstream.
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
}

/**
 * The device's base metrics identifier (ULT-740), kept in `stash` and minted there on first use,
 * when `minted` runs. Strictly local: it never leaves the device and no backend, Postgres table, or
 * PostHog project ever sees it. Both wire ids derive from it one-way, so the server cannot link the
 * event stream to the error-report stream, but a user who reveals the base id to support lets
 * support recompute both derivations and join their two histories on purpose.
 *
 * A stash that throws (cookie blocking, private mode, quota) degrades to an in-memory id held for the
 * page's lifetime. The memory cache is what keeps the degraded id STABLE: a fresh id per call would
 * make every event look like a new device, silently inflating funnel and retention counts, worse
 * than dropping the events. And an id lookup must never break the wallet action that fired the
 * event, so a refused stash is logged and the memory id answers.
 */
export function deviceBaseId(
  stash: Pick<DeviceStash, "get" | "set">,
  minted: () => void = () => {},
): () => string {
  const memory: { id?: string } = {}
  const stored = () => {
    let id = stash.get(BASE_ID_KEY)
    if (!id) {
      id = memory.id ?? crypto.randomUUID()
      stash.set(BASE_ID_KEY, id)
      minted()
    }
    return (memory.id = id)
  }
  return () =>
    bestEffortSync("storage.unavailable", stored, undefined) ?? (memory.id ??= crypto.randomUUID())
}

/**
 * A run of hex, base64 or base64url characters long enough to encode a key or an id. It never
 * starts at a `/`, so a URL keeps its `://` for the scrub's URL rule.
 */
const OPAQUE_RUN = /[A-Za-z0-9+_=-][A-Za-z0-9+/_=-]{15,}/g
const HEX_ADDRESS = /^0x[0-9a-f]+$/i

/**
 * Text a report copies or sends: `scrubErrorText`, after any run that could encode a PRF output, a
 * key, a credential id, a user handle or a signature (16 or more encoding characters, holding a
 * letter and a digit) becomes `[token]`. Stricter than the analytics scrub, which keeps a long id
 * whole so it can be traced; a `0x` run is left to its `[hex]` rule. The runs go first, whole: the
 * scrub's amount rule would cut one into pieces too short to match.
 */
export function scrubReportText(text: string): string {
  return scrubErrorText(
    text.replace(OPAQUE_RUN, (run) =>
      !HEX_ADDRESS.test(run) && /[A-Za-z]/.test(run) && /\d/.test(run) ? "[token]" : run,
    ),
  )
}

/** How deep a report follows an error's `cause`, and how much of it a report carries. */
const CAUSE_DEPTH = 5
const ERROR_LINE_MAX = 512
const ERROR_TEXT_MAX = 2_048

/** A `WalletError`'s code and scrubbed detail, else the error's scrubbed message or name. */
function reportedMessage(error: Error): string {
  if (error instanceof WalletError)
    return error.detail ? `${error.code}: ${scrubReportText(error.detail)}` : error.code
  return scrubReportText(diagnosticText(error)) || scrubReportText(error.name)
}

/**
 * The error's `Name: message`, then a `Caused by: Name: message` line for each error its `cause`
 * wraps, five deep: scrubbed for a report, each line cut to 512 characters and all of them to 2048.
 */
export function reportedErrorLines(error: Error): string[] {
  const lines: string[] = []
  let length = 0
  let wrapped: unknown = error
  for (let depth = 0; depth <= CAUSE_DEPTH && wrapped instanceof Error; depth++) {
    const named = `${scrubReportText(wrapped.name).slice(0, 64)}: ${reportedMessage(wrapped)}`
    const line = (depth ? `Caused by: ${named}` : named).slice(0, ERROR_LINE_MAX)
    length += line.length + (depth ? 1 : 0)
    if (length > ERROR_TEXT_MAX) break
    lines.push(line)
    wrapped = wrapped.cause
  }
  return lines
}

export function createUsage({ target, live, baseId }: UsageDeps): Usage {
  const { url, platform, signupPlatform, appVersion } = target
  let consentGranted: () => boolean = () => false
  const enabled = () => !!url && live() && consentGranted()
  const sessionId = () => deriveId(SID_DOMAIN, baseId())

  /** Fire-and-forget POST; keepalive survives page unload. A failed send is logged, never thrown. */
  const post = (path: string, body: Record<string, unknown>, init: RequestInit = {}): void => {
    void bestEffort(
      "unknown",
      fetch(`${url}${path}`, {
        method: "POST",
        keepalive: true,
        headers: BODY_TYPE,
        body: JSON.stringify(body),
        ...init,
      }),
    )
  }

  return {
    bindConsent(granted) {
      consentGranted = granted
    },
    enabled,
    sessionId,
    reportId: () => deriveId(RID_DOMAIN, baseId()),
    // Optional analytics must never break the wallet action that fired it.
    event(event, props) {
      bestEffortSync(
        "unknown",
        () => {
          if (!enabled()) return
          post("/events", {
            event,
            session_id: sessionId(),
            platform,
            app_version: appVersion,
            props,
          })
        },
        undefined,
      )
    },
    signupEvent(event, props) {
      bestEffortSync(
        "unknown",
        () => {
          if (!url || !live()) return
          // The cookie stays off: a ping that must carry nothing identifying.
          post(
            "/events",
            { event, platform: signupPlatform, app_version: appVersion, props },
            { credentials: "omit" },
          )
        },
        undefined,
      )
    },
    paylinkEvent(event) {
      bestEffortSync(
        "unknown",
        () => {
          if (!enabled()) return
          post("/paylink-events", { ...event, app_version: appVersion })
        },
        undefined,
      )
    },
    async report({ title, message, error, context, env, diagnostics, origin }) {
      if (!live()) return true
      if (!url) return false
      const stacks: string[] = []
      let wrapped: unknown = error
      for (let depth = 0; depth <= 5 && wrapped instanceof Error; depth++) {
        if (wrapped.stack) stacks.push(wrapped.stack)
        wrapped = wrapped.cause
      }
      const frames = stacks.length
        ? await bestEffort(
            "unknown",
            import("./stackFrames").then((m) => m.reportFrames(stacks, origin)),
          )
        : undefined
      try {
        const res = await fetch(`${url}/error-reports`, {
          method: "POST",
          headers: BODY_TYPE,
          body: JSON.stringify({
            title: scrubReportText(title),
            message: (error
              ? [
                  reportedMessage(error).slice(0, ERROR_LINE_MAX),
                  ...reportedErrorLines(error).slice(1),
                ].join("\n")
              : scrubReportText(message)
            ).slice(0, ERROR_TEXT_MAX),
            type: error && scrubReportText(error.name).slice(0, 64),
            frames,
            context,
            // Report-scoped id, NOT the analytics id: report free text may carry raw tags or
            // addresses, and sharing the analytics id would let one report de-anonymize the whole
            // event stream.
            session_id: deriveId(RID_DOMAIN, baseId()),
            platform,
            app_version: appVersion,
            env,
            diagnostics,
          }),
        })
        return res.ok
      } catch {
        return false
      }
    },
  }
}
