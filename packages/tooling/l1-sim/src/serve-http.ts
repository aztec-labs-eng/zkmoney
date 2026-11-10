import { createServer, type Server } from "node:http"
import type { L1Provider } from "./provider"

/**
 * The provider behind a JSON-RPC URL, for tools that only take one (forge, a
 * node-side service): single and batch requests, nothing else. Node only.
 */
export function serveHttp(provider: L1Provider, port: number, host = "127.0.0.1"): Promise<Server> {
  const answer = async (call: { id?: unknown; method: string; params?: unknown[] }) => {
    try {
      return { jsonrpc: "2.0", id: call.id ?? null, result: await provider.request(call) }
    } catch (err) {
      const { code, message, data } = err as { code?: number; message?: string; data?: unknown }
      return {
        jsonrpc: "2.0",
        id: call.id ?? null,
        error: { code: code ?? -32603, message: message ?? String(err), data },
      }
    }
  }
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", async () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch {
        res.writeHead(400).end()
        return
      }
      const reply = Array.isArray(parsed)
        ? await Promise.all(parsed.map(answer))
        : await answer(parsed as never)
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(reply))
    })
  })
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)))
}
