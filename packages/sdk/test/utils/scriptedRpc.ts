/**
 * A `fetchFn` for viem's http transport that answers JSON-RPC from a script, so a reader is tested
 * over a real client: the ABI encoding, the batching and every failure shape viem produces.
 */
import { vi } from "vitest"

export type RpcRequest = { id: number; method: string; params?: unknown[] }

/** One request's body. */
export type ItemAnswer<R = unknown> =
  | { result: R }
  | { rpcError: { code: number; message: string; data?: `0x${string}` } }
/** A failure of the whole response, taking down every request batched with the one carrying it. */
export type WholeAnswer =
  | { httpStatus: number }
  | { malformedJson: true }
  | { throws: Error }
  | { hang: true }
export type RpcAnswer<R = unknown> = ItemAnswer<R> | WholeAnswer

export const isWholeAnswer = (answer: RpcAnswer): answer is WholeAnswer =>
  !("result" in answer) && !("rpcError" in answer)

const abortRejection = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
  })

export function scriptedRpcFetch(answerFor: (request: RpcRequest) => RpcAnswer) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body)) as RpcRequest | RpcRequest[]
    const requests = Array.isArray(parsed) ? parsed : [parsed]
    const answers = requests.map((request) => [request, answerFor(request)] as const)

    const whole = answers.map(([, answer]) => answer).find(isWholeAnswer)
    if (whole) {
      if ("throws" in whole) throw whole.throws
      if ("hang" in whole) return abortRejection(init?.signal)
      if ("malformedJson" in whole) {
        return new Response("{not json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      return new Response("upstream failure", { status: whole.httpStatus })
    }

    const body = answers.map(([request, answer]) => ({
      jsonrpc: "2.0",
      id: request.id,
      ...(isWholeAnswer(answer)
        ? {}
        : "result" in answer
        ? { result: answer.result }
        : { error: answer.rpcError }),
    }))
    return new Response(JSON.stringify(Array.isArray(parsed) ? body : body[0]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  })
}
