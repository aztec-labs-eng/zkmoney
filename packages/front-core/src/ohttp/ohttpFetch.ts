import {
  DEFAULT_PADDING_BUCKETS,
  ENCAPSULATED_RESPONSE_OVERHEAD,
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  OhttpError,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
  parseKeyConfigs,
  selectKeyConfig,
  type BhttpRequest,
  type Field,
  type KeyConfig,
} from "@obsidion/ohttp"
import { WalletError, bestEffort } from "@obsidion/core/errors"

/**
 * Four of the largest padding buckets, sealed: far above the largest measured node response (about
 * 400 KB). It bounds memory, not traffic.
 */
export const DEFAULT_MAX_RESPONSE_BYTES =
  4 * DEFAULT_PADDING_BUCKETS[DEFAULT_PADDING_BUCKETS.length - 1]! + ENCAPSULATED_RESPONSE_OVERHEAD

export interface OhttpFetchOptions {
  /** The relay resource that the client posts each encapsulated request to. */
  relayUrl: string
  /** The gateway's origin. The relay must be another origin (RFC 9458 §6). */
  gatewayOrigin: string
  /** The gateway's `application/ohttp-keys` list. The first P-256/AES-128-GCM key is used. */
  keyConfigs: Uint8Array
  /** The fetch that reaches the relay. */
  fetchImpl?: typeof fetch
  /** The largest encapsulated response the client reads, in bytes. */
  maxResponseBytes?: number
}

/** A status whose response must not have a body (Fetch standard, "null body status"). */
const isNullBodyStatus = (status: number) => status === 204 || status === 205 || status === 304

/**
 * A `fetch` that sends each request through an Oblivious HTTP relay (RFC 9458) to the gateway,
 * which makes the request to its target. It holds no state between requests and never retries:
 * the Runtime's backoff owns retries.
 *
 * Failures are `WalletError`s: `ohttp.relayUnreachable` for a network error, a redirect or a relay
 * 5xx, `ohttp.rejected` for a relay or gateway 4xx, and `ohttp.invalidResponse` for a response that
 * is not `message/ohttp-res`, is over the cap, or does not open or decode. A relative request URL,
 * or a request that cannot be sealed, is an `invariant`. An abort rejects with the signal's reason,
 * as `fetch` does. A target's own status comes back as the returned `Response`'s status.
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
      if (status >= 500) throw new WalletError("ohttp.relayUnreachable", `relay answered ${status}`)
      if (status >= 400) throw new WalletError("ohttp.rejected", `relay answered ${status}`)
      throw new WalletError("ohttp.invalidResponse", `relay answered ${status}`)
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
      return toResponse(decodeResponse(await sealed.openResponse(body)))
    } catch (cause) {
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

/** A request that cannot be sealed, for example without WebCrypto in an insecure context. */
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

/**
 * Fields a binary HTTP request must not carry (RFC 9113 §8.2.2, RFC 9458 §5.1). The URL names the
 * host and the framing carries the length, so dropping them changes nothing the target sees.
 */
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
 * The target comes from the request's parsed absolute URL; the fragment never leaves the client.
 * URL parsing leaves a backslash raw in a query, which the codec refuses, so it is percent-encoded.
 * The codec refuses a path that starts with "//", as another host could be read from it.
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
