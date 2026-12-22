export type RpcFetch = (
  host: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
  noRetry?: boolean,
) => Promise<{ response: unknown; headers: { get: (name: string) => string | null | undefined } }>

interface RpcRequest {
  id: number | string
}

export const MAX_REQUEST_BYTES = 60_000

function pack<T>(calls: T[], sizes: number[], maxBytes: number): T[][] {
  const groups: T[][] = []
  let group: T[] = []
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

const failedAnswers = (calls: RpcRequest[], message: string, data: unknown) =>
  calls.map(({ id }) => ({ jsonrpc: "2.0", id, error: { code: -32000, message, data } }))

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

export function withApiKey(fetch: RpcFetch, header: string, apiKey: string): RpcFetch {
  return (host, body, extraHeaders = {}, noRetry) =>
    fetch(host, body, { ...extraHeaders, [header]: apiKey }, noRetry)
}
