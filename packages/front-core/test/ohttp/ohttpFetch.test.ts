// @vitest-environment node
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import {
  type BhttpRequest,
  MEDIA_TYPE_REQUEST,
  MEDIA_TYPE_RESPONSE,
  REFUSAL_FIELD,
} from "@obsidion/ohttp"
import { createOhttpFetch } from "../../src/ohttp/ohttpFetch"
import { fakeRelay } from "./fakeRelay"

const RELAY = "https://relay.example/gateway.example"
const GATEWAY = "https://gateway.example"
const code = (c: string) => expect.objectContaining({ name: "WalletError", code: c })

const relayAnswering = (response: () => Response) => {
  const posts: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    posts.push(String(input))
    return response()
  }
  return { fetchImpl, posts }
}

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise((done) => (s.closeAllConnections(), s.close(done)))),
  )
})

/** A loopback relay over real HTTP, for the behavior that only a real `fetch` has. */
async function loopbackRelay(handle: Parameters<typeof createServer>[1]) {
  const server = createServer(handle)
  servers.push(server)
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe("createOhttpFetch", () => {
  it("carries a JSON-RPC call to its target and returns the target's answer", async () => {
    const seen: BhttpRequest[] = []
    const relay = await fakeRelay((request) => {
      seen.push(request)
      return {
        status: 200,
        headers: [["content-type", "application/json"]],
        body: '{"jsonrpc":"2.0","result":"0x2a","id":1}',
      }
    })
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    const body = '{"jsonrpc":"2.0","method":"node_getBlockNumber","params":[],"id":1}'

    const response = await ohttpFetch("https://node.example:8443/rpc?x=1#frag", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": "k" },
      body,
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ jsonrpc: "2.0", result: "0x2a", id: 1 })
    expect(seen).toEqual([
      expect.objectContaining({
        method: "POST",
        scheme: "https",
        authority: "node.example:8443",
        path: "/rpc?x=1",
        headers: expect.arrayContaining([
          ["content-type", "application/json"],
          ["x-api-key", "k"],
        ]),
        content: new TextEncoder().encode(body),
      }),
    ])
    const [post] = relay.posts
    expect(post?.url).toBe(RELAY)
    expect(post?.init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" })
    expect(new Headers(post?.init.headers).get("content-type")).toBe(MEDIA_TYPE_REQUEST)
    expect(new TextDecoder("latin1").decode(post?.init.body as Uint8Array)).not.toContain(
      "node_getBlockNumber",
    )
  })

  it("drops the fields a binary HTTP request cannot carry", async () => {
    const seen: BhttpRequest[] = []
    const relay = await fakeRelay((request) => (seen.push(request), { status: 200 }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })

    const response = await ohttpFetch("https://node.example/rpc", {
      method: "POST",
      headers: {
        "host": "elsewhere.example",
        "connection": "keep-alive",
        "keep-alive": "timeout=5",
        "te": "gzip",
        "expect": "100-continue",
        "content-length": "999",
        "x-api-key": "k",
      },
      body: "{}",
    })

    expect(response.status).toBe(200)
    expect(seen[0]?.authority).toBe("node.example")
    expect(seen[0]?.headers.map(([name]) => name).sort()).toEqual(["content-type", "x-api-key"])
  })

  it("reads a response padded to the largest bucket under the default cap", async () => {
    const big = "x".repeat(4 * 1024 * 1024 - 64)
    const relay = await fakeRelay(() => ({ status: 200, body: big }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    expect((await (await ohttpFetch("https://node.example/")).text()).length).toBe(big.length)
  })

  it("returns a target's error status as the response, not as a relay failure", async () => {
    const targetBody = '{"error":"unavailable"}'
    const relay = await fakeRelay(() => ({ status: 503, body: targetBody }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    const response = await ohttpFetch("https://node.example/missing")
    expect(response.status).toBe(503)
    expect(await response.text()).toBe(targetBody)
  })

  it.each([
    [503, "ohttp.relayUnreachable"],
    [504, "ohttp.relayUnreachable"],
    [429, "ohttp.relayUnreachable"],
    [403, "ohttp.rejected"],
    [413, "ohttp.rejected"],
  ])("maps the gateway's own %i to %s", async (status, expected) => {
    const relay = await fakeRelay(() => ({ status, headers: [[REFUSAL_FIELD, "?1"]] }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(code(expected))
  })

  it("returns a null-body status without a body", async () => {
    const relay = await fakeRelay(() => ({ status: 204 }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    const response = await ohttpFetch("https://node.example/")
    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
  })

  it.each([
    ["a relay 503", 503, "ohttp.relayUnreachable"],
    ["a relay 429", 429, "ohttp.relayUnreachable"],
    ["a relay 408", 408, "ohttp.relayUnreachable"],
    ["a relay 400", 400, "ohttp.rejected"],
    ["a gateway 422", 422, "ohttp.rejected"],
    ["a 302 the fetch did not follow", 302, "ohttp.invalidResponse"],
  ])("maps %s to its code with exactly one outbound call", async (_, status, expected) => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const relay = relayAnswering(() => new Response("refused", { status }))
    const ohttpFetch = createOhttpFetch({
      relayUrl: RELAY,
      gatewayOrigin: GATEWAY,
      keyConfigs,
      fetchImpl: relay.fetchImpl,
    })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(code(expected))
    expect(relay.posts).toEqual([RELAY])
  })

  it("keeps the mapped error when the refused body cannot be dropped", async () => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const broken = new ReadableStream({ start: (controller) => controller.error(new Error("x")) })
    const ohttpFetch = createOhttpFetch({
      relayUrl: RELAY,
      gatewayOrigin: GATEWAY,
      keyConfigs,
      fetchImpl: relayAnswering(() => new Response(broken, { status: 503 })).fetchImpl,
    })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(
      code("ohttp.relayUnreachable"),
    )
  })

  it("percent-encodes a backslash in the query", async () => {
    const seen: BhttpRequest[] = []
    const relay = await fakeRelay((request) => (seen.push(request), { status: 200 }))
    const ohttpFetch = createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, ...relay })
    await ohttpFetch("https://node.example/a?q=x\\y")
    expect(seen[0]?.path).toBe("/a?q=x%5Cy")
  })

  it.each([
    ["a relative request URL", "/svc/predicate/v2/attestation"],
    ["a path another host can be read from", "https://node.example//evil.example/x"],
  ])("refuses %s before anything leaves the client", async (_, url) => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const relay = relayAnswering(() => new Response(null, { status: 500 }))
    const ohttpFetch = createOhttpFetch({
      relayUrl: RELAY,
      gatewayOrigin: GATEWAY,
      keyConfigs,
      fetchImpl: relay.fetchImpl,
    })
    await expect(ohttpFetch(url)).rejects.toEqual(code("invariant"))
    expect(relay.posts).toEqual([])
  })

  it("maps a network error to ohttp.relayUnreachable", async () => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const ohttpFetch = createOhttpFetch({
      relayUrl: RELAY,
      gatewayOrigin: GATEWAY,
      keyConfigs,
      fetchImpl: () => Promise.reject(new TypeError("fetch failed")),
    })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(
      code("ohttp.relayUnreachable"),
    )
  })

  it.each([
    [
      "a wrong media type",
      () => new Response(new Uint8Array(64), { headers: { "content-type": "application/json" } }),
    ],
    [
      "a declared length over the cap",
      () =>
        new Response(new Uint8Array(64), {
          headers: { "content-type": MEDIA_TYPE_RESPONSE, "content-length": "4096" },
        }),
    ],
    [
      "a streamed body over the cap",
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(512))
            },
          }),
          { headers: { "content-type": MEDIA_TYPE_RESPONSE } },
        ),
    ],
    [
      "a body that does not open",
      () => new Response(new Uint8Array(64), { headers: { "content-type": MEDIA_TYPE_RESPONSE } }),
    ],
  ])("refuses %s as ohttp.invalidResponse", async (_, response) => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const ohttpFetch = createOhttpFetch({
      relayUrl: RELAY,
      gatewayOrigin: GATEWAY,
      keyConfigs,
      fetchImpl: relayAnswering(response).fetchImpl,
      maxResponseBytes: 1024,
    })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(code("ohttp.invalidResponse"))
  })

  it("refuses a relay redirect and never reaches its location", async () => {
    const hits: string[] = []
    const relayUrl = await loopbackRelay((req, res) => {
      hits.push(req.url ?? "")
      if (req.url === "/relay") res.writeHead(307, { location: "/elsewhere" }).end()
      else res.writeHead(200, { "content-type": MEDIA_TYPE_RESPONSE }).end()
    })
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const ohttpFetch = createOhttpFetch({
      relayUrl: `${relayUrl}/relay`,
      gatewayOrigin: GATEWAY,
      keyConfigs,
    })
    await expect(ohttpFetch("https://node.example/")).rejects.toEqual(
      code("ohttp.relayUnreachable"),
    )
    expect(hits).toEqual(["/relay"])
  })

  it("rejects with the abort reason when the caller aborts", async () => {
    const relayUrl = await loopbackRelay(() => {
      // Never answers: the caller's abort ends the request.
    })
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    const ohttpFetch = createOhttpFetch({ relayUrl, gatewayOrigin: GATEWAY, keyConfigs })
    const controller = new AbortController()
    const pending = ohttpFetch("https://node.example/", { signal: controller.signal })
    const reason = new Error("caller stopped")
    setTimeout(() => controller.abort(reason), 20)
    await expect(pending).rejects.toBe(reason)
  })

  it.each([
    ["a relay on the gateway's origin", { relayUrl: `${GATEWAY}/relay` }],
    ["a relative relay URL", { relayUrl: "/svc/relay" }],
    ["a key list with no supported key", { keyConfigs: new Uint8Array(0) }],
  ])("refuses %s at construction", async (_, override) => {
    const { keyConfigs } = await fakeRelay(() => ({ status: 200 }))
    expect(() =>
      createOhttpFetch({ relayUrl: RELAY, gatewayOrigin: GATEWAY, keyConfigs, ...override }),
    ).toThrow(expect.objectContaining({ code: "config.invalid" }))
  })
})
