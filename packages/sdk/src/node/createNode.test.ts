import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { createNode } from "./createNode.js"

let server: Server | undefined

afterEach(async () => {
  vi.useRealTimers()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)))
  server = undefined
})

describe("createNode", () => {
  it("retries a 5xx and sends the API key on every attempt", async () => {
    const keys: (string | undefined)[] = []
    server = createServer((req: IncomingMessage, res) => {
      let body = ""
      req.on("data", (chunk) => (body += chunk))
      req.on("end", () => {
        keys.push(req.headers[AZTEC_API_KEY_HEADER.toLowerCase()] as string | undefined)
        if (keys.length === 1) {
          res.writeHead(503).end("unavailable")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        const calls = JSON.parse(body) as { id: number }[]
        res.end(JSON.stringify(calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: 7 }))))
      })
    })
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    // Backoff waits are timers; fake them so the retry does not sleep for real.
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const block = createNode(url, "secret-key").getBlockNumber()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await block).toBe(7)
    expect(keys).toEqual(["secret-key", "secret-key"])
  })
})
