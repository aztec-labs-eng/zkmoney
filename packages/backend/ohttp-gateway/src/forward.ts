import { type BhttpRequest, type BhttpResponse, type Field, REFUSAL_FIELD } from "@obsidion/ohttp"
import type { JsonRpc, Target } from "./config.js"
import { isCanonicalPath } from "./path.js"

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
  | "clientGone"

export interface Forwarded {
  readonly response: BhttpResponse
  readonly outcome: Outcome
}

/**
 * Fixed answers in place of the target's, so a client cannot tell upstream failures apart. The
 * refusal field marks them as the gateway's.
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
    // Nginx's "client closed request": no one reads it, and it is no upstream failure.
    clientGone: 499,
  }[outcome]
  const headers: Field[] = [[REFUSAL_FIELD, "?1"]]
  if (retryAfter !== undefined) headers.push(["retry-after", String(retryAfter)])
  return { outcome, response: { status, headers, content: new Uint8Array(0), trailers: [] } }
}

/** Response fields the client gets: what our clients read. The rest fingerprints the target. */
const isPassed = (name: string) =>
  name === "content-type" || name === "retry-after" || name.startsWith("x-aztec-")

/**
 * The target the request's origin names, and whether a route allows it. A path URL parsing would
 * change is never allowed, so the pattern sees what the upstream receives.
 */
export function matchTarget(
  targets: readonly Target[],
  request: BhttpRequest,
): { target?: Target; allowed: boolean } {
  const origin = `${request.scheme}://${request.authority.toLowerCase()}`
  const target = targets.find((t) => t.origin === origin)
  if (!target) return { allowed: false }
  const allowed =
    isCanonicalPath(request.path) &&
    target.routes.some((r) => r.method === request.method && r.path.test(request.path))
  return { target, allowed }
}

/** Per-target admission: a concurrency limit and a fixed one-minute window of calls. */
export class Admission {
  private readonly active = new Map<string, number>()
  private readonly windows = new Map<string, { start: number; count: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A release function, or the refusal when the target is full. Only an admitted request counts,
   * as its `calls`; one whose calls would pass the rate is refused whole.
   */
  admit(target: Target, calls: number): (() => void) | Forwarded {
    const active = this.active.get(target.name) ?? 0
    if (active >= target.concurrency) return refusal("busy", 1)
    if (target.ratePerMinute !== undefined) {
      const now = this.now()
      const start = now - (now % 60_000)
      const window = this.windows.get(target.name)
      const current = window?.start === start ? window : { start, count: 0 }
      if (current.count + calls > target.ratePerMinute) {
        return refusal("rateLimited", Math.ceil((start + 60_000 - now) / 1000))
      }
      current.count += calls
      this.windows.set(target.name, current)
    }
    this.active.set(target.name, active + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.active.set(target.name, (this.active.get(target.name) ?? 1) - 1)
    }
  }
}

const KEY_END = /[\t\n\r ]*:/y

/**
 * Whether an object in `json`, which `JSON.parse` accepts, repeats a key. Case is ignored, as some
 * parsers ignore it.
 */
function repeatsKey(json: string): boolean {
  /** The keys of each open object; undefined for an array. */
  const open: (Set<string> | undefined)[] = []
  for (let i = 0; i < json.length; i++) {
    const char = json[i]
    if (char === "{") open.push(new Set())
    else if (char === "[") open.push(undefined)
    else if (char === "}" || char === "]") open.pop()
    else if (char === '"') {
      const start = i
      for (i++; json[i] !== '"'; i++) if (json[i] === "\\") i++
      KEY_END.lastIndex = i + 1
      // Only a key has a colon after it.
      if (!KEY_END.test(json)) continue
      const keys = open.at(-1)!
      const key = (JSON.parse(json.slice(start, i + 1)) as string).toLowerCase()
      if (keys.has(key)) return true
      keys.add(key)
    }
  }
  return false
}

/**
 * The methods of a JSON-RPC call or batch, or undefined when `content` is neither. With
 * `uniqueKeys`, a body that repeats a key is neither: the upstream gets the client's bytes, and
 * its parser may read another of the key's values.
 */
function rpcMethods(content: Uint8Array, uniqueKeys: boolean): unknown[] | undefined {
  let text: string
  let body: unknown
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(content)
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (uniqueKeys && repeatsKey(text)) return undefined
  const calls = Array.isArray(body) ? body : [body]
  if (calls.length === 0) return undefined
  return calls.map((call: unknown) =>
    typeof call === "object" && call !== null ? (call as { method?: unknown }).method : undefined,
  )
}

/** The body's calls. A batch over the cap, or a method the target does not list, is refused. */
function checkJsonRpc({ maxBatch, methods }: JsonRpc, content: Uint8Array): number | Forwarded {
  const called = rpcMethods(content, methods !== undefined)
  if (!called) return refusal("malformed")
  if (called.length > maxBatch) return refusal("tooLarge")
  const listed = (m: unknown) => typeof m === "string" && (!methods || methods.test(m))
  return called.every(listed) ? called.length : refusal("notAllowed")
}

/**
 * The calls the request makes, one unless it is a JSON-RPC batch, or a refusal for content the
 * target does not take. Checked before admission.
 */
export function checkContent(target: Target, request: BhttpRequest): number | Forwarded {
  if (request.content.length > target.maxRequestBytes) return refusal("tooLarge")
  const bodyless = request.method === "GET" || request.method === "HEAD"
  if (bodyless && request.content.length > 0) return refusal("malformed")
  return target.jsonRpc ? checkJsonRpc(target.jsonRpc, request.content) : 1
}

/** The base and path joined as text; undefined when URL parsing would change the result. */
function upstreamUrl(target: Target, path: string): URL | undefined {
  const joined = path === "/" ? target.upstreamPath || "/" : `${target.upstreamPath}${path}`
  const url = new URL(`${target.upstreamOrigin}${joined}`)
  return url.pathname + url.search === joined ? url : undefined
}

function upstreamHeaders(target: Target, request: BhttpRequest): Headers {
  const headers = new Headers()
  for (const [name, value] of request.headers) {
    if (target.requestHeaders.has(name) && !target.headers.has(name)) headers.append(name, value)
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

/**
 * Sends an admitted request to `target`, and aborts it once `gone` does. Every upstream failure
 * maps to a fixed refusal.
 */
export async function forward(
  target: Target,
  request: BhttpRequest,
  fetchImpl: typeof fetch,
  gone: AbortSignal,
): Promise<Forwarded> {
  const url = upstreamUrl(target, request.path)
  if (!url) return refusal("notAllowed")
  const bodyless = request.method === "GET" || request.method === "HEAD"
  const timeout = AbortSignal.timeout(target.timeoutMs)
  const signal = AbortSignal.any([timeout, gone])
  try {
    const upstream = await fetchImpl(url.href, {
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
    if (gone.aborted) return refusal("clientGone")
    if (timeout.aborted) return refusal("timeout")
    return refusal("upstreamError")
  }
}
