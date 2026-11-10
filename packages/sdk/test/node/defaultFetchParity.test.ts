/**
 * createNode's `fetchImpl` adapter re-expresses stdlib's `defaultFetch`, a recorded exception
 * (docs/conventions/node-fetch-seam.md). Each case drives both through the node client over the same
 * answer and fails when they send different requests or reach the caller differently.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { defaultFetch } from "@aztec-labs/foundation/json-rpc/client"
import { NoRetryError } from "@aztec-labs/foundation/retry"
import { createNode } from "../../src/node/createNode.js"

const NODE_URL = "https://node.test/rpc"
type Calls = { id: number }[]
const rpc = (calls: Calls) => calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: 42 }))

const cases: [string, (calls: Calls) => Response][] = [
  ["an ok JSON-RPC answer", (calls) => Response.json(rpc(calls))],
  ["an ok body that is not JSON", () => new Response("<html></html>")],
  ["a 502 that is not JSON", () => new Response("bad gateway", { status: 502 })],
  ["a 403 JSON error", () => Response.json({ error: { message: "forbidden" } }, { status: 403 })],
  ["a 500 JSON error", () => Response.json({ error: { message: "boom" } }, { status: 500 })],
  [
    "a network error",
    () => {
      throw new TypeError("fetch failed")
    },
  ],
]

/** What the caller sees of a failed read: the client's error, its JSON-RPC code, the fetch's error. */
function failure(error: unknown) {
  const cause = (error as Error).cause as { code?: number; data?: unknown } | undefined
  const data = cause?.data
  return {
    error: (error as Error).constructor.name,
    code: cause?.code,
    fetchError:
      data instanceof NoRetryError ? "NoRetryError" : data instanceof Error ? "Error" : typeof data,
  }
}

/** One read through `client`, its outcome and the request it sent. */
async function outcome(answer: (calls: Calls) => Response, client: (f: typeof fetch) => unknown) {
  const sent: unknown[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const body = await request.text()
    sent.push({
      url: request.url,
      method: request.method,
      headers: [...request.headers],
      credentials: request.credentials,
      body,
    })
    return answer(JSON.parse(body) as Calls)
  }
  const node = client(fetchImpl) as { getBlockNumber(): Promise<unknown> }
  const result = await node.getBlockNumber().then(
    (value) => ({ value }),
    (error: unknown) => failure(error),
  )
  return { result, sent }
}

describe("createNode's fetchImpl adapter against stdlib's defaultFetch", () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(cases)("behaves alike on %s", async (_, answer) => {
    const stdlib = await outcome(answer, (fetchImpl) => {
      vi.stubGlobal("fetch", fetchImpl)
      return createAztecNodeClient(NODE_URL, { fetch: defaultFetch })
    })
    vi.unstubAllGlobals()
    const ours = await outcome(answer, (fetchImpl) =>
      createNode(NODE_URL, undefined, undefined, { fetchImpl }),
    )
    expect(ours).toEqual(stdlib)
  })
})
