import type { BhttpRequest, BhttpResponse, Field } from "@obsidion/ohttp"
import { RESERVED_FIELDS, type Target } from "./config.js"

/** Why a request did not get the target's own answer; `ok` when it did. */
export type Outcome =
  | "ok"
  | "malformed"
  | "notAllowed"
  | "tooLarge"
  | "rateLimited"
  | "busy"
  | "timeout"
  | "upstreamError"
  | "upstreamTooLarge"

export interface Forwarded {
  readonly response: BhttpResponse
  readonly outcome: Outcome
}

/**
 * Fixed answers the gateway gives in place of the target's. They carry nothing about the
 * upstream, so a client cannot tell one upstream failure from another.
 */
export function refusal(outcome: Exclude<Outcome, "ok">, retryAfter?: number): Forwarded {
  const status = {
    malformed: 400,
    notAllowed: 403,
    tooLarge: 413,
    rateLimited: 429,
    busy: 503,
    timeout: 504,
    upstreamError: 502,
    upstreamTooLarge: 502,
  }[outcome]
  const headers: Field[] = retryAfter === undefined ? [] : [["retry-after", String(retryAfter)]]
  return { outcome, response: { status, headers, content: new Uint8Array(0), trailers: [] } }
}

/**
 * Client fields never sent upstream: the fields the gateway owns, the client's network identity
 * and cookies, and `accept-encoding`, so the response cap counts decoded bytes.
 */
const DROPPED_FIELDS: ReadonlySet<string> = new Set([
  ...RESERVED_FIELDS,
  "proxy-authorization",
  "proxy-authenticate",
  "cookie",
  "forwarded",
  "via",
  "x-real-ip",
  "origin",
  "referer",
  "accept-encoding",
])

const isDropped = (name: string) => DROPPED_FIELDS.has(name) || name.startsWith("x-forwarded-")

/** Response fields the client gets: what our clients read. The rest fingerprints the target. */
const isPassed = (name: string) =>
  name === "content-type" || name === "retry-after" || name.startsWith("x-aztec-")

/**
 * The target whose origin the request names, and whether one of its routes allows the method and
 * path. No target when the origin is not one.
 */
export function matchTarget(
  targets: readonly Target[],
  request: BhttpRequest,
): { target?: Target; allowed: boolean } {
  const origin = `${request.scheme}://${request.authority.toLowerCase()}`
  const target = targets.find((t) => t.origin === origin)
  if (!target) return { allowed: false }
  const allowed = target.routes.some(
    (r) => r.method === request.method && r.path.test(request.path),
  )
  return { target, allowed }
}

/** Per-target admission: a concurrency limit and a fixed one-minute window. */
export class Admission {
  private readonly active = new Map<string, number>()
  private readonly windows = new Map<string, { start: number; count: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A release function, or the refusal when the target is full. */
  admit(target: Target): (() => void) | Forwarded {
    if (target.ratePerMinute !== undefined) {
      const now = this.now()
      const start = now - (now % 60_000)
      const window = this.windows.get(target.name)
      const current = window?.start === start ? window : { start, count: 0 }
      if (current.count >= target.ratePerMinute) {
        return refusal("rateLimited", Math.ceil((start + 60_000 - now) / 1000))
      }
      current.count++
      this.windows.set(target.name, current)
    }
    const active = this.active.get(target.name) ?? 0
    if (active >= target.concurrency) return refusal("busy", 1)
    this.active.set(target.name, active + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.active.set(target.name, (this.active.get(target.name) ?? 1) - 1)
    }
  }
}

/** The upstream URL is the base and the validated path joined as text, never URL-resolved. */
function upstreamUrl(target: Target, path: string): string {
  return path === "/" ? target.upstream : `${target.upstream}${path}`
}

function upstreamHeaders(target: Target, request: BhttpRequest): Headers {
  const headers = new Headers()
  for (const [name, value] of request.headers) {
    if (!isDropped(name) && !target.headers.has(name)) headers.append(name, value)
  }
  for (const [name, value] of target.headers) headers.set(name, value)
  return headers
}

class OverCap extends Error {}

/** The body, or OverCap once it passes `max` bytes. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number) {
  if (body === null) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    size += next.value.length
    if (size > max) {
      await reader.cancel()
      throw new OverCap()
    }
    chunks.push(next.value)
  }
  return Buffer.concat(chunks)
}

/** Sends `request` to `target` and maps every upstream failure to a fixed refusal. */
export async function forward(
  target: Target,
  request: BhttpRequest,
  fetchImpl: typeof fetch,
): Promise<Forwarded> {
  if (request.content.length > target.maxRequestBytes) return refusal("tooLarge")
  const bodyless = request.method === "GET" || request.method === "HEAD"
  if (bodyless && request.content.length > 0) return refusal("malformed")
  const signal = AbortSignal.timeout(target.timeoutMs)
  try {
    const upstream = await fetchImpl(upstreamUrl(target, request.path), {
      method: request.method,
      headers: upstreamHeaders(target, request),
      ...(bodyless ? {} : { body: request.content }),
      redirect: "manual",
      signal,
    })
    const declared = Number(upstream.headers.get("content-length"))
    if (declared > target.maxResponseBytes) {
      await upstream.body?.cancel()
      return refusal("upstreamTooLarge")
    }
    const content = await readCapped(upstream.body, target.maxResponseBytes)
    // A redirect's location is dropped, so the client could not follow it.
    if (upstream.status < 200 || (upstream.status >= 300 && upstream.status < 400)) {
      return refusal("upstreamError")
    }
    const headers: Field[] = []
    upstream.headers.forEach((value, name) => {
      if (isPassed(name)) headers.push([name, value])
    })
    return { outcome: "ok", response: { status: upstream.status, headers, content, trailers: [] } }
  } catch (cause) {
    if (cause instanceof OverCap) return refusal("upstreamTooLarge")
    if (signal.aborted) return refusal("timeout")
    return refusal("upstreamError")
  }
}
