import {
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
import { WalletError } from "@obsidion/core/errors"

/** Provisional until the spike measures the largest node response. */
export const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024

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
 * Failures are `WalletError`s: `ohttp.relayUnreachable` for a network error or a relay 5xx,
 * `ohttp.rejected` for a relay or gateway 4xx, and `ohttp.invalidResponse` for a response that is
 * not `message/ohttp-res`, is over the cap, or does not open or decode. An abort rejects with the
 * signal's reason, as `fetch` does. A target's own status comes back as the returned `Response`'s
 * status.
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
    const request = new Request(input, init)
    const { signal } = request
    const sealed = await encapsulateRequest(keyConfig, encode(await toBhttpRequest(request)))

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
      await response.body?.cancel()
      if (status >= 500) throw new WalletError("ohttp.relayUnreachable", `relay answered ${status}`)
      if (status >= 400) throw new WalletError("ohttp.rejected", `relay answered ${status}`)
      throw new WalletError("ohttp.invalidResponse", `relay answered ${status}`)
    }
    const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (mediaType !== MEDIA_TYPE_RESPONSE) {
      await response.body?.cancel()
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

/** The target comes from the request's own absolute URL; the fragment never leaves the client. */
async function toBhttpRequest(request: Request): Promise<BhttpRequest> {
  const url = new URL(request.url)
  const headers: Field[] = []
  request.headers.forEach((value, name) => headers.push([name, value]))
  return {
    method: request.method,
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    path: `${url.pathname}${url.search}`,
    headers,
    content: new Uint8Array(await request.arrayBuffer()),
    trailers: [],
  }
}

/** Reads the body, and stops reading as soon as it passes `max` bytes. */
async function readCapped(response: Response, max: number, signal: AbortSignal) {
  const declared = Number(response.headers.get("content-length"))
  if (declared > max) {
    await response.body?.cancel()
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
      await reader.cancel()
      throw signal.reason
    }
    if (next.done) break
    size += next.value.length
    if (size > max) {
      await reader.cancel()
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
