import { GOOGLE_REVOKE_ENDPOINT, GOOGLE_TOKEN_ENDPOINT } from "../../src/auth/googleOAuth.js"

export interface FakeGoogle {
  fetch: typeof fetch
  /** Bodies posted to the token endpoint, newest last. */
  tokenCalls: URLSearchParams[]
  revokeCalls: URLSearchParams[]
  /** Queued token-endpoint responses, consumed in order; the last one repeats. */
  tokenResponses: { status: number; body: Record<string, unknown> }[]
}

/** A Google that answers from a queue, so a suite can stage a refresh failure without a network. */
export function fakeGoogle(
  tokenResponses: FakeGoogle["tokenResponses"] = [
    {
      status: 200,
      body: {
        access_token: "at-1",
        refresh_token: "rt-1",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      },
    },
  ],
): FakeGoogle {
  const google: FakeGoogle = {
    tokenCalls: [],
    revokeCalls: [],
    tokenResponses,
    fetch: undefined as never,
  }
  google.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString()
    const body = new URLSearchParams(String(init?.body ?? ""))
    if (url === GOOGLE_TOKEN_ENDPOINT) {
      google.tokenCalls.push(body)
      const next =
        google.tokenResponses.length > 1
          ? google.tokenResponses.shift()!
          : google.tokenResponses[0]!
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      })
    }
    if (url === GOOGLE_REVOKE_ENDPOINT) {
      google.revokeCalls.push(body)
      return new Response("", { status: 200 })
    }
    throw new Error(`unexpected fetch to ${url}`)
  }) as typeof fetch
  return google
}
