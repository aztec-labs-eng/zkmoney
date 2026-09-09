/**
 * A Gmail stand-in that answers by URL, records what was asked, and never waits.
 *
 * Response FACTORIES, not responses: a retried request needs its own body each attempt, and
 * handing out one Response twice locks its stream on the second read.
 */

import { GmailClient, type GmailClientEvent } from "../../src/gmail/client.js"
import { RateBudget } from "../../src/gmail/rateBudget.js"

export interface Call {
  path: string
  params: URLSearchParams
  authorization: string | null
}

export type Responder = (call: Call, attempt: number) => Response | Error

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

export const googleError = (status: number, reason: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code: status, message: reason, errors: [{ reason }] } }), {
    status,
    headers,
  })

export function gmailHarness(responder: Responder, options: { tokens?: string[] } = {}) {
  const calls: Call[] = []
  // One clock for the client and the budget: a quota wait is served by the budget, so a real timer
  // there would make the suite sit out every backoff it asserts on.
  const sleeps: number[] = []
  let at = 1_700_000_000_000
  const sleep = async (ms: number) => {
    sleeps.push(ms)
    at += ms
  }
  const events: GmailClientEvent[] = []
  const tokens = options.tokens ?? ["token-1"]
  let tokenIndex = 0

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = new Headers(init?.headers)
    const call: Call = {
      path: url.pathname,
      params: url.searchParams,
      authorization: headers.get("authorization"),
    }
    calls.push(call)
    const attempt = calls.filter((c) => c.path === call.path).length
    const next = responder(call, attempt)
    if (next instanceof Error) throw next
    return next
  }) as unknown as typeof fetch

  const client = new GmailClient({
    tenantId: "tenant-1",
    getAccessToken: async () => tokens[Math.min(tokenIndex++, tokens.length - 1)] as string,
    fetchImpl,
    sleep,
    random: () => 0.5,
    now: () => at,
    // Wide enough that only quota penalties, never refills, show up in `sleeps`.
    budget: new RateBudget({ unitsPerSecond: 1e6, burstUnits: 1e6, now: () => at, sleep }),
    onEvent: (event) => events.push(event),
  })

  return { client, calls, sleeps, events }
}
