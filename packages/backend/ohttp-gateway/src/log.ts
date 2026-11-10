import type { OhttpErrorCode } from "@obsidion/ohttp"
import { structuredLogRecord, type LogPrimitive } from "@obsidion/service-runtime/logging"
import type { Outcome } from "./forward.js"

/**
 * One line per `message/ohttp-req`. It holds no body, path, method, key id or cause: only the
 * target's name, a closed outcome and the codec's error code.
 */
export interface GatewayEvent {
  /** The target's name; "none" when the request named no target or did not open. */
  readonly target: string
  readonly outcome: Outcome | "keyRejected" | "undecryptable" | "internal"
  /** The status the client sees: the sealed one once the request opened, else the outer one. */
  readonly status: number
  readonly code?: OhttpErrorCode
  readonly requestBytes: number
  readonly responseBytes: number
  readonly latencyMs: number
}

export type GatewayLog = (event: GatewayEvent) => void

/** The minute the event happened in, so a line cannot be matched to the relay's own timing. */
export function floorToMinute(date: Date): Date {
  return new Date(date.getTime() - (date.getTime() % 60_000))
}

/** Writes each event as one JSON line, timestamped to the minute. */
export function jsonLog(
  environment: string | undefined,
  write: (line: string) => void = (line) => console.log(line),
  now: () => Date = () => new Date(),
): GatewayLog {
  return (event) => {
    const fields: Record<string, LogPrimitive | undefined> = { ...event }
    const record = structuredLogRecord(
      { ...fields, level: "info", service: "ohttp-gateway", environment, event: "ohttp.request" },
      () => floorToMinute(now()),
    )
    write(JSON.stringify(record))
  }
}
