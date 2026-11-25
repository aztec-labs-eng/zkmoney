// The v5 node client sends every call made in one tick as one JSON-RPC batch, up to 10 MB. A v5
// tag sync makes about 84 calls' worth of tags for each known sender in one tick, so an account
// with many senders sends one POST of hundreds of KB. A CDN or API gateway in front of a v5 node
// can refuse a body that large, and a browser then sees only a failed fetch. This module splits
// each batch into POSTs of at most `MAX_REQUEST_BYTES`. It imports nothing, so a test can run it
// outside the pinned v5 checkout.

/** The JSON-RPC fetch the Aztec node client takes (`JsonRpcFetch` in `@aztec/foundation`). */
export type RpcFetch = (
  host: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
  noRetry?: boolean,
) => Promise<{ response: unknown; headers: { get: (name: string) => string | null | undefined } }>

interface RpcRequest {
  id: number | string
}

/** The largest request body sent: under the 64 KiB a WAF can inspect, with room for headers. */
export const MAX_REQUEST_BYTES = 60_000

/**
 * Packs `calls` in order into groups whose encoded array is at most `maxBytes`. A call that is
 * larger on its own goes alone: the node then accepts or refuses it as it did before.
 */
function pack<T>(calls: T[], sizes: number[], maxBytes: number): T[][] {
  const groups: T[][] = []
  let group: T[] = []
  // An encoded array is `[`, the calls joined by `,`, and `]`.
  let bytes = 2
  calls.forEach((call, i) => {
    if (group.length && bytes + 1 + sizes[i] > maxBytes) {
      groups.push(group)
      group = []
      bytes = 2
    }
    bytes += sizes[i] + (group.length ? 1 : 0)
    group.push(call)
  })
  if (group.length) groups.push(group)
  return groups
}

/** The answer the node client gives a call whose request failed. */
const failedAnswers = (calls: RpcRequest[], message: string, data: unknown) =>
  calls.map(({ id }) => ({ jsonrpc: "2.0", id, error: { code: -32000, message, data } }))

/**
 * `fetch`, with each JSON-RPC batch over `maxBytes` sent as several POSTs at once. The answers
 * come back in the batch's order. A POST that fails, after `fetch`'s own retries, fails only its
 * own calls. `encode` must be the encoding the client sends (`jsonStringify`).
 */
export function splitBatches(
  fetch: RpcFetch,
  encode: (value: unknown) => string,
  maxBytes = MAX_REQUEST_BYTES,
): RpcFetch {
  return async (host, body, extraHeaders, noRetry) => {
    if (!Array.isArray(body)) return fetch(host, body, extraHeaders, noRetry)
    const calls = body as RpcRequest[]
    const groups = pack(
      calls,
      calls.map((call) => encode(call).length),
      maxBytes,
    )
    if (groups.length <= 1) return fetch(host, body, extraHeaders, noRetry)

    const sent = await Promise.allSettled(
      groups.map((group) => fetch(host, group, extraHeaders, noRetry)),
    )
    const headers = sent.find((s) => s.status === "fulfilled")?.value.headers ?? {
      get: () => undefined,
    }
    const response = sent.flatMap((s, i) => {
      if (s.status === "rejected")
        return failedAnswers(groups[i], (s.reason as Error)?.message ?? "Failed request", s.reason)
      const answer = s.value.response
      if (Array.isArray(answer) && answer.length === groups[i].length) return answer
      return failedAnswers(
        groups[i],
        (answer as { message?: string } | undefined)?.message ?? "Failed request",
        answer,
      )
    })
    return { response, headers }
  }
}

/** `fetch`, with the node gateway's API key on every request. */
export function withApiKey(fetch: RpcFetch, header: string, apiKey: string): RpcFetch {
  return (host, body, extraHeaders = {}, noRetry) =>
    fetch(host, body, { ...extraHeaders, [header]: apiKey }, noRetry)
}
