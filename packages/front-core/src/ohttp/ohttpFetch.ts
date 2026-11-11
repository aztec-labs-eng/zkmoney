import {
  DEFAULT_PADDING_BUCKETS,
  ENCAPSULATED_RESPONSE_OVERHEAD,
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  OhttpError,
  REFUSAL_FIELD,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
  parseKeyConfigs,
  selectKeyConfig,
  type BhttpRequest,
  type Field,
  type KeyConfig,
} from "@obsidion/ohttp"
import { WalletError, bestEffort, type ErrorCode } from "@obsidion/core/errors"

/** Bounds memory, not traffic: four of the largest padding buckets, sealed. */
export const DEFAULT_MAX_RESPONSE_BYTES =
  4 * DEFAULT_PADDING_BUCKETS[DEFAULT_PADDING_BUCKETS.length - 1]! + ENCAPSULATED_RESPONSE_OVERHEAD

export interface OhttpFetchOptions {
  relayUrl: string
  /** The gateway's origin. The relay must be another origin (RFC 9458 §6). */
  gatewayOrigin: string
  /** The gateway's `application/ohttp-keys` list. The first P-256/AES-128-GCM key is used. */
  keyConfigs: Uint8Array
  fetchImpl?: typeof fetch
  /** Cap on the encapsulated response, in bytes. */
  maxResponseBytes?: number
}

/** A relay's non-200 status or a gateway's refusal: an answer, unlike a request that was lost. */
export class OhttpStatusError extends WalletError {
  constructor(readonly status: number, from: "relay" | "gateway") {
    super(statusCode(status), `${from} answered ${status}`)
  }
}

/** A status whose response must not have a body (Fetch standard, "null body status"). */
const isNullBodyStatus = (status: number) => status === 204 || status === 205 || status === 304

/**
 * The code for a relay's non-200 status or a gateway's refusal: a busy, slow or unreachable hop is
 * `ohttp.relayUnreachable`, which a later try may get past.
 */
function statusCode(status: number): ErrorCode {
  if (status >= 500 || status === 408 || status === 429) return "ohttp.relayUnreachable"
  return status >= 400 ? "ohttp.rejected" : "ohttp.invalidResponse"
}

/**
 * A `fetch` through the OHTTP relay. Never retries; failures, the gateway's own refusals among
 * them, are `ohttp.*` WalletErrors. A body cut mid-stream is `ohttp.relayUnreachable`, though the
 * target may have acted.
 */
export function createOhttpFetch(options: OhttpFetchOptions): typeof fetch {
  const relay = absoluteUrl(options.relayUrl, "relayUrl")
  const gateway = absoluteUrl(options.gatewayOrigin, "gatewayOrigin")
  if (relay.origin === gateway.origin) {
    throw new WalletError("config.invalid", "the OHTTP relay and gateway share an origin")
  }
  const keyConfig = selectKey(options.keyConfigs)
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => fetch(input, init))
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const relayUrl = relay.href

  return async (input, init) => {
    // A browser would resolve a relative URL against the page and send the page origin as target.
    if (typeof input === "string" && !isAbsolute(input)) {
      throw new WalletError("invariant", `OHTTP request URL is not absolute: ${input}`)
    }
    const request = new Request(input, init)
    const { signal } = request
    const sealed = await seal(keyConfig, encode(await toBhttpRequest(request)))

    let response: Response
    try {
      response = await fetchImpl(relayUrl, {
        method: "POST",
        headers: { "content-type": MEDIA_TYPE_REQUEST },
        body: sealed.encapsulated,
        redirect: "error",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal,
      })
    } catch (cause) {
      if (signal.aborted) throw signal.reason
      throw new WalletError("ohttp.relayUnreachable", String(cause), { cause })
    }

    const status = response.status
    if (status !== 200) {
      await discard(response)
      throw new OhttpStatusError(status, "relay")
    }
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (mediaType !== MEDIA_TYPE_RESPONSE) {
      await discard(response)
      throw new WalletError(
        "ohttp.invalidResponse",
        `relay answered ${mediaType ?? "no"} media type`,
      )
    }

    const body = await readCapped(response, maxResponseBytes, signal)
    try {
      const answer = decodeResponse(await sealed.openResponse(body))
      if (answer.headers.some(([name]) => name === REFUSAL_FIELD)) {
        throw new OhttpStatusError(answer.status, "gateway")
      }
      return toResponse(answer)
    } catch (cause) {
      if (cause instanceof WalletError) throw cause
      throw new WalletError("ohttp.invalidResponse", String(cause), { cause })
    }
  }
}

function isAbsolute(url: string): boolean {
  try {
    new URL(url)
    return true
  } catch {
    return false
  }
}

function absoluteUrl(value: string, name: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch (cause) {
    throw new WalletError("config.invalid", `OHTTP ${name} is not a URL`, { cause })
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new WalletError("config.invalid", `OHTTP ${name} is not an http(s) URL`)
  }
  return url
}

/** Drops a body the client will not read; a failure to drop it must not hide the mapped error. */
async function discard(response: Response): Promise<void> {
  if (response.body) await bestEffort("unknown", response.body.cancel())
}

/** Sealing fails without WebCrypto, as in an insecure context. */
async function seal(keyConfig: KeyConfig, request: Uint8Array) {
  try {
    return await encapsulateRequest(keyConfig, request)
  } catch (cause) {
    throw new WalletError("invariant", `OHTTP request not sealed: ${String(cause)}`, { cause })
  }
}

/** A request the codec refuses, such as a non-latin-1 header, is a caller's bug. */
function encode(request: BhttpRequest): Uint8Array {
  try {
    return encodeRequest(request)
  } catch (cause) {
    if (cause instanceof OhttpError) throw new WalletError("invariant", cause.message, { cause })
    throw cause
  }
}

function selectKey(keyConfigs: Uint8Array): KeyConfig {
  try {
    return selectKeyConfig(parseKeyConfigs(keyConfigs))
  } catch (cause) {
    if (cause instanceof OhttpError)
      throw new WalletError("config.invalid", cause.message, { cause })
    throw cause
  }
}

/** Fields binary HTTP forbids (RFC 9113 §8.2.2, RFC 9458 §5.1); the URL and framing carry them. */
const HOP_FIELDS: readonly string[] = [
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "expect",
  "content-length",
]

/**
 * The fragment never leaves the client. URL parsing leaves a backslash raw in a query, which the
 * codec refuses, so it is percent-encoded.
 */
async function toBhttpRequest(request: Request): Promise<BhttpRequest> {
  const url = new URL(request.url)
  const headers: Field[] = []
  request.headers.forEach((value, name) => {
    if (!HOP_FIELDS.includes(name)) headers.push([name, value])
  })
  return {
    method: request.method,
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    path: `${url.pathname}${url.search.replaceAll("\\", "%5C")}`,
    headers,
    content: new Uint8Array(await request.arrayBuffer()),
    trailers: [],
  }
}

/** Reads the body, and stops reading as soon as it passes `max` bytes. */
async function readCapped(response: Response, max: number, signal: AbortSignal) {
  const declared = Number(response.headers.get("content-length"))
  if (declared > max) {
    await discard(response)
    throw new WalletError("ohttp.invalidResponse", `response declares ${declared} bytes`)
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>
    try {
      next = await reader.read()
    } catch (cause) {
      if (signal.aborted) throw signal.reason
      throw new WalletError("ohttp.relayUnreachable", String(cause), { cause })
    }
    if (signal.aborted) {
      await bestEffort("unknown", reader.cancel())
      throw signal.reason
    }
    if (next.done) break
    size += next.value.length
    if (size > max) {
      await bestEffort("unknown", reader.cancel())
      throw new WalletError("ohttp.invalidResponse", `response is over ${max} bytes`)
    }
    chunks.push(next.value)
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function toResponse(decoded: ReturnType<typeof decodeResponse>): Response {
  const headers = new Headers()
  for (const [name, value] of decoded.headers) headers.append(name, value)
  const body = isNullBodyStatus(decoded.status) ? null : decoded.content
  return new Response(body, { status: decoded.status, headers })
}
