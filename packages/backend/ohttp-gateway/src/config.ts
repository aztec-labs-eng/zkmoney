import { z } from "zod"

/** A value read from the environment at boot, so `TARGETS` never holds a secret. */
const fromEnv = z.object({ env: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).strict()
const value = z.union([z.string().min(1), fromEnv])

const FIELD_NAME = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/
// RFC 9110 §5.5, non-empty: what `Headers` accepts without throwing on every request.
const FIELD_VALUE = /^[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?$/
const METHOD = /^[A-Z]+$/
const MIB = 1024 * 1024

/** Below CloudFront's origin read timeout (`ohttp-gateway.tf`): a slow target gets a sealed 504. */
export const MAX_TARGET_TIMEOUT_MS = 45_000

/** Client fields every target receives; a target names any others in `requestHeaders`. */
export const BASE_REQUEST_FIELDS: readonly string[] = ["content-type", "accept"]

const routeSchema = z
  .object({
    method: z.string().regex(METHOD),
    /** A regular expression the whole path, with its query, must match. */
    path: z.string().min(1),
    /** False keeps the route listed but refused. */
    enabled: z.boolean().default(true),
  })
  .strict()

const targetSchema = z
  .object({
    /** The name logs and metrics use. */
    name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
    /** The origin the client names in its request. */
    origin: z.string(),
    /** Where the gateway sends it; may hold a secret path. The origin when absent. */
    upstream: value.optional(),
    routes: z.array(routeSchema).min(1),
    /** Client fields sent upstream besides `BASE_REQUEST_FIELDS`; every other one is dropped. */
    requestHeaders: z.array(z.string().regex(FIELD_NAME)).default([]),
    /** Fields the gateway sets on every upstream request, replacing the client's. */
    headers: z.record(z.string().regex(FIELD_NAME), value).default({}),
    maxRequestBytes: z
      .number()
      .int()
      .positive()
      .max(16 * MIB),
    maxResponseBytes: z
      .number()
      .int()
      .positive()
      .max(8 * MIB),
    timeoutMs: z.number().int().min(100).max(MAX_TARGET_TIMEOUT_MS),
    concurrency: z.number().int().min(1).max(100_000),
    /**
     * Calls per minute for this target, per gateway task: a JSON-RPC batch counts each of its
     * calls, any other request one. Unlimited when absent.
     */
    ratePerMinute: z.number().int().positive().optional(),
    /** A JSON-RPC target: each body is a call or a batch of calls. */
    jsonRpc: z
      .object({
        /** The most calls one body may carry. */
        maxBatch: z.number().int().positive(),
        /** A regular expression every call's method must match; any method when absent. */
        methods: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

const targetsSchema = z.array(targetSchema).min(1)

export interface Route {
  readonly method: string
  readonly path: RegExp
}

export interface JsonRpc {
  readonly maxBatch: number
  readonly methods: RegExp | undefined
}

export interface Target {
  readonly name: string
  readonly origin: string
  readonly upstreamOrigin: string
  /** The upstream base URL's path without a trailing "/"; empty at the root. */
  readonly upstreamPath: string
  /** The enabled routes. */
  readonly routes: readonly Route[]
  /** Client fields passed upstream. */
  readonly requestHeaders: ReadonlySet<string>
  readonly headers: ReadonlyMap<string, string>
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
  readonly timeoutMs: number
  readonly concurrency: number
  readonly ratePerMinute: number | undefined
  readonly jsonRpc: JsonRpc | undefined
}

/** Fields the gateway owns: the client may not set them, and `TARGETS` may not inject them. */
export const RESERVED_FIELDS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "expect",
])

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

function resolve(v: z.infer<typeof value>, env: NodeJS.ProcessEnv, what: string): string {
  if (typeof v === "string") return v
  const resolved = env[v.env]
  if (!resolved) throw new Error(`${what} reads ${v.env}, which is unset`)
  return resolved
}

/** https, or http on loopback (local and tests). Never logs the URL: it may hold a key. */
function parseHttpUrl(text: string, what: string): URL {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`${what} is not a URL`)
  }
  const plain = url.protocol === "http:" && LOOPBACK.has(url.hostname)
  if (url.protocol !== "https:" && !plain) throw new Error(`${what} must be https`)
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${what} must not carry userinfo, a query or a fragment`)
  }
  return url
}

/** `source` matching a whole string. */
function compileWhole(source: string, what: string): RegExp {
  try {
    return new RegExp(`^(?:${source})$`)
  } catch {
    throw new Error(`${what} is not a valid regular expression`)
  }
}

/** Parses `TARGETS` and resolves its `{ env }` references from `env`. */
export function parseTargets(json: string, env: NodeJS.ProcessEnv): Target[] {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new Error("TARGETS is not JSON")
  }
  const parsed = targetsSchema.safeParse(raw)
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => i.path.join(".")).join(", ")
    throw new Error(`TARGETS is invalid at ${where}`)
  }
  const names = new Set<string>()
  const origins = new Set<string>()
  return parsed.data.map((t) => {
    const what = `target ${t.name}`
    const origin = parseHttpUrl(t.origin, `${what} origin`)
    if (origin.origin !== t.origin) throw new Error(`${what} origin must be a bare origin`)
    if (names.has(t.name) || origins.has(t.origin)) {
      throw new Error(`${what} repeats a name or origin`)
    }
    names.add(t.name)
    origins.add(t.origin)
    const upstream = resolve(t.upstream ?? t.origin, env, `${what} upstream`)
    const upstreamUrl = parseHttpUrl(upstream, `${what} upstream`)
    const headers = new Map<string, string>()
    for (const [name, v] of Object.entries(t.headers)) {
      if (RESERVED_FIELDS.has(name)) throw new Error(`${what} may not inject ${name}`)
      const resolved = resolve(v, env, `${what} header ${name}`)
      if (!FIELD_VALUE.test(resolved))
        throw new Error(`${what} header ${name} is not a field value`)
      headers.set(name, resolved)
    }
    const requestHeaders = new Set([...BASE_REQUEST_FIELDS, ...t.requestHeaders])
    for (const name of requestHeaders) {
      if (RESERVED_FIELDS.has(name)) throw new Error(`${what} may not pass ${name}`)
    }
    // Compiled even when disabled, so a bad pattern fails at boot either way.
    const upstreamPath = upstreamUrl.pathname.replace(/\/+$/, "")
    const routes = t.routes.map((r, i) => ({
      enabled: r.enabled,
      method: r.method,
      path: compileWhole(r.path, `${what} route ${i}`),
    }))
    const { jsonRpc } = t
    if (jsonRpc && t.ratePerMinute !== undefined && jsonRpc.maxBatch > t.ratePerMinute) {
      throw new Error(`${what} maxBatch is over its ratePerMinute`)
    }
    return {
      name: t.name,
      origin: t.origin,
      upstreamOrigin: upstreamUrl.origin,
      upstreamPath,
      routes: routes.filter((r) => r.enabled).map(({ method, path }) => ({ method, path })),
      requestHeaders,
      headers,
      maxRequestBytes: t.maxRequestBytes,
      maxResponseBytes: t.maxResponseBytes,
      timeoutMs: t.timeoutMs,
      concurrency: t.concurrency,
      ratePerMinute: t.ratePerMinute,
      jsonRpc: jsonRpc && {
        maxBatch: jsonRpc.maxBatch,
        methods: jsonRpc.methods ? compileWhole(jsonRpc.methods, `${what} methods`) : undefined,
      },
    }
  })
}
