/** The fake L1 behind HTTP, for code that builds its own client: a `fetch` that speaks JSON-RPC. */
import type { Address, Hex } from "viem"
import type { FakeL1 } from "./fakeL1"

export type RpcCall = { id: number; method: string; params: { to?: Address; data?: Hex }[] }

/** Whether `call` is the compact balance read as the RPC sees it: an `eth_call` to no address. */
export const isCompactRead = ({ method, params }: RpcCall) =>
  method === "eth_call" && !params[0]!.to

/**
 * A `fetch` to an RPC over `l1`. It fails a request that holds a call `drops` names, as a browser
 * does when a refusal has no CORS headers.
 */
export const rpcOf =
  (l1: FakeL1, drops: (call: RpcCall) => boolean) => async (_url: string, init: RequestInit) => {
    const calls = JSON.parse(init.body as string) as RpcCall[]
    if (calls.some(drops)) throw new TypeError("Failed to fetch")
    return Response.json(
      await Promise.all(
        calls.map(async ({ id, method, params }) => {
          const [answer] = await Promise.allSettled([
            l1.client.request({ method, params } as never),
          ])
          return answer.status === "fulfilled"
            ? { jsonrpc: "2.0", id, result: answer.value }
            : { jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted" } }
        }),
      ),
    )
  }
