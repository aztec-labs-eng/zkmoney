import { z } from "zod"

/** A value read from the environment at boot, so `TARGETS` never holds a secret. */
const fromEnv = z.object({ env: z.string().regex(/^[A-Z][A-Z0-9_]*$/) }).strict()
const value = z.union([z.string().min(1), fromEnv])

const FIELD_NAME = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/
const METHOD = /^[A-Z]+$/
const MIB = 1024 * 1024

const routeSchema = z
  .object({
    method: z.string().regex(METHOD),
    /** A regular expression the whole path, with its query, must match. */
    path: z.string().min(1),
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
    timeoutMs: z.number().int().min(100).max(120_000),
    concurrency: z.number().int().min(1).max(100_000),
    /** Requests per minute for this target, per gateway task. Unlimited when absent. */
    ratePerMinute: z.number().int().positive().optional(),
  })
  .strict()

const targetsSchema = z.array(targetSchema).min(1)

export interface Route {
  readonly method: string
  readonly path: RegExp
}

export interface Target {
  readonly name: string
  readonly origin: string
  /** The upstream base URL without a trailing "/". */
  readonly upstream: string
  readonly routes: readonly Route[]
  readonly headers: ReadonlyMap<string, string>
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
  readonly timeoutMs: number
  readonly concurrency: number
  readonly ratePerMinute: number | undefined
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

function compilePath(source: string, what: string): RegExp {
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
    parseHttpUrl(upstream, `${what} upstream`)
    const headers = new Map<string, string>()
    for (const [name, v] of Object.entries(t.headers)) {
      if (RESERVED_FIELDS.has(name)) throw new Error(`${what} may not inject ${name}`)
      headers.set(name, resolve(v, env, `${what} header ${name}`))
    }
    return {
      name: t.name,
      origin: t.origin,
      upstream: upstream.replace(/\/+$/, ""),
      routes: t.routes.map((r, i) => ({
        method: r.method,
        path: compilePath(r.path, `${what} route ${i}`),
      })),
      headers,
      maxRequestBytes: t.maxRequestBytes,
      maxResponseBytes: t.maxResponseBytes,
      timeoutMs: t.timeoutMs,
      concurrency: t.concurrency,
      ratePerMinute: t.ratePerMinute,
    }
  })
}
