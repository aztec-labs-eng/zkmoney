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

export interface UsageTarget {
  url: string | undefined
  platform: string
  signupPlatform: string
  appVersion: string
}

export interface UsageReport {
  title: string
  message: string
  error?: Error
  context?: string
  env?: unknown
  diagnostics?: unknown
  origin: string
}

export interface UsageDeps {
  target: UsageTarget
  live(): boolean
  baseId(): string
}

export interface Usage {
  bindConsent(granted: () => boolean): void
  enabled(): boolean
  sessionId(): string
  reportId(): string
  event(event: string, props?: TelemetryProps): void
  signupEvent(event: string, props?: TelemetryProps): void
  paylinkEvent(event: PaylinkLifecycleEvent): void
  report(report: UsageReport): Promise<boolean>
}

export const BASE_ID_KEY = "zkm_bid"

const SID_DOMAIN = "zkm.sid.v1"
const RID_DOMAIN = "zkm.rid.v1"

const BODY_TYPE = { "content-type": "text/plain" }

export function deriveId(domain: string, base: string): string {
  const bytes = sha256(new TextEncoder().encode(`${domain}:${base}`)).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(
    16,
    20,
  )}-${hex.slice(20)}`
}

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

const OPAQUE_RUN = /[A-Za-z0-9+_=-][A-Za-z0-9+/_=-]{15,}/g
const HEX_ADDRESS = /^0x[0-9a-f]+$/i

export function scrubReportText(text: string): string {
  return scrubErrorText(
    text.replace(OPAQUE_RUN, (run) =>
      !HEX_ADDRESS.test(run) && /[A-Za-z]/.test(run) && /\d/.test(run) ? "[token]" : run,
    ),
  )
}

const CAUSE_DEPTH = 5
const ERROR_LINE_MAX = 512
const ERROR_TEXT_MAX = 2_048

function reportedMessage(error: Error): string {
  if (error instanceof WalletError)
    return error.detail ? `${error.code}: ${scrubReportText(error.detail)}` : error.code
  return scrubReportText(diagnosticText(error)) || scrubReportText(error.name)
}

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
