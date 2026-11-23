import { setTimeout as sleep } from "node:timers/promises"
import {
  ENCAPSULATED_RESPONSE_OVERHEAD,
  REFUSAL_FIELD,
  decodeResponse,
  encapsulateRequest,
  encodeRequest,
} from "@obsidion/ohttp"
import { describe, expect, it } from "vitest"
import {
  NEXT_SEED,
  closedOrigin,
  keyList,
  post,
  request,
  send,
  startGateway,
  startUpstream,
  target,
  text,
} from "./support.js"

const NODE = "https://node.example"
const REFUSED: [string, string] = [REFUSAL_FIELD, "?1"]

describe("forwarding", () => {
  it("passes only the allowed client fields, and injects the target's", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway(
      [
        target("node", upstream.origin, {
          headers: { "x-api-key": { env: "NODE_KEY" } },
          requestHeaders: ["x-obsidion-bootstrap-signature"],
        }),
      ],
      { env: { NODE_KEY: "injected-key" } },
    )
    const sent = await send(
      gateway,
      request(NODE, {
        headers: [
          ["content-type", "application/json"],
          ["accept", "application/json"],
          ["x-api-key", "client-key"],
          ["x-obsidion-bootstrap-signature", "sig"],
          ["cookie", "a=b"],
          ["x-forwarded-for", "203.0.113.9"],
          ["authorization", "Bearer client"],
          ["x-http-method-override", "DELETE"],
          ["x-original-url", "/admin"],
          ["accept-encoding", "br"],
        ],
      }),
    )
    expect(sent.response?.status).toBe(200)
    const [seen] = upstream.seen
    expect(seen?.url).toBe("/")
    expect(seen?.headers["x-api-key"]).toBe("injected-key")
    expect(seen?.headers["x-obsidion-bootstrap-signature"]).toBe("sig")
    expect(seen?.headers.accept).toBe("application/json")
    for (const name of [
      "cookie",
      "x-forwarded-for",
      "authorization",
      "x-http-method-override",
      "x-original-url",
    ]) {
      expect(seen?.headers[name]).toBeUndefined()
    }
    expect(seen?.headers["accept-encoding"]).not.toBe("br")
    expect(seen?.body.toString()).toContain('"id":4242')
  })

  it("joins the upstream base and the path as text, so the base's own path is kept", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway(
      [
        target(
          "l1",
          { env: "L1_RPC_URL" },
          {
            routes: [
              { method: "POST", path: "/" },
              { method: "GET", path: "/status\\?q=[a-z]+" },
            ],
          },
        ),
      ],
      { env: { L1_RPC_URL: `${upstream.origin}/v2/secret-key/` } },
    )
    await send(gateway, request("https://l1.example"))
    await send(
      gateway,
      request("https://l1.example", {
        method: "GET",
        path: "/status?q=ok",
        content: new Uint8Array(0),
      }),
    )
    expect(upstream.seen.map((s) => s.url)).toEqual([
      "/v2/secret-key",
      "/v2/secret-key/status?q=ok",
    ])
  })

  it("passes only content-type, retry-after and x-aztec-* back, and pads to a bucket", async () => {
    const upstream = await startUpstream((req, res) => {
      res.setHeader("content-type", "application/json")
      res.setHeader("retry-after", "7")
      res.setHeader("x-aztec-version", "6.0.0")
      res.setHeader("set-cookie", "s=1")
      res.setHeader("server", "upstream/1.2")
      res.setHeader("x-amzn-requestid", "abc")
      res.statusCode = req.url === "/" ? 429 : 200
      res.end(req.url === "/" ? "{}" : "x".repeat(5000))
    })
    const gateway = await startGateway([
      target("node", upstream.origin, { routes: [{ method: "POST", path: "/(big)?" }] }),
    ])
    const small = await send(gateway, request(NODE))
    expect(small.response?.status).toBe(429)
    expect(Object.fromEntries(small.response!.headers)).toEqual({
      "content-type": "application/json",
      "retry-after": "7",
      "x-aztec-version": "6.0.0",
    })
    expect(small.sealedBytes).toBe(1024 + ENCAPSULATED_RESPONSE_OVERHEAD)
    const big = await send(gateway, request(NODE, { path: "/big" }))
    expect(text(big.response)).toHaveLength(5000)
    expect(big.sealedBytes).toBe(16384 + ENCAPSULATED_RESPONSE_OVERHEAD)
  })

  it("serves the RFC 9540 path that relays post to", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([target("node", upstream.origin)])
    const sent = await send(gateway, request(NODE), 0, "/.well-known/ohttp-gateway")
    expect(sent.response?.status).toBe(200)
  })
})

describe("refusals", () => {
  it.each([
    ["an origin that is no target", request("https://elsewhere.example"), 403],
    ["the target's origin over another scheme", request("http://node.example"), 403],
    ["a method the target does not allow", request(NODE, { method: "PUT" }), 403],
    ["a path the target does not allow", request(NODE, { path: "/admin" }), 403],
    ["a query on an exact path", request(NODE, { path: "/?x=1" }), 403],
    ["content over the target's cap", request(NODE, { content: new Uint8Array(1025) }), 413],
    ["content on a GET", request(NODE, { method: "GET" }), 400],
  ])("refuses %s inside a sealed response, without calling it", async (_name, bhttp, status) => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([
      target("node", upstream.origin, {
        routes: [
          { method: "POST", path: "/" },
          { method: "GET", path: "/" },
        ],
        maxRequestBytes: 1024,
      }),
    ])
    const sent = await send(gateway, bhttp)
    expect(sent.status).toBe(200)
    expect(sent.response?.status).toBe(status)
    expect(sent.response?.headers).toEqual([REFUSED])
    expect(upstream.seen).toHaveLength(0)
  })

  it.each([
    [256, 200, 1],
    [257, 400, 0],
  ])("answers a request of %i headers with %i", async (count, status, calls) => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([target("node", upstream.origin)])
    // Encoded by hand: the encoder refuses a section the decoder would.
    const part = (s: string) => [s.length, ...new TextEncoder().encode(s)]
    const fields = Array.from({ length: count }, () => [1, 0x78, 0]).flat()
    const bhttp = Uint8Array.from([
      0,
      ...part("POST"),
      ...part("https"),
      ...part("node.example"),
      ...part("/"),
      0x40 | (fields.length >> 8),
      fields.length & 0xff,
      ...fields,
      0,
      0,
    ])
    const sealed = await encapsulateRequest((await keyList(gateway))[0]!, bhttp)
    const sent = await post(gateway, sealed.encapsulated, "/gateway", async (bytes) =>
      decodeResponse(await sealed.openResponse(bytes)),
    )
    expect(sent.response?.status).toBe(status)
    expect(upstream.seen).toHaveLength(calls)
  })

  it.each([
    [
      "a batch over the cap",
      '[{"method":"eth_call"},{"method":"eth_call"},{"method":"eth_call"}]',
      413,
    ],
    ["a method the target does not list", '{"method":"debug_traceTransaction"}', 403],
    ["one unlisted method in a batch", '[{"method":"eth_call"},{"method":"trace_block"}]', 403],
    ["a call without a method", '[{"method":"eth_call"},{"id":1}]', 403],
    ["a body that is not JSON-RPC", "eth_call", 400],
    ["an empty batch", "[]", 400],
    ["a repeated key", '{"method":"debug_traceTransaction","method":"eth_call"}', 400],
    ["a key repeated in another case", '{"method":"eth_call","Method":"trace_block"}', 400],
    ["a key repeated as an escape", '{"\\u006dethod":"trace_block","method":"eth_call"}', 400],
    [
      "a key repeated inside a call",
      '{"method":"eth_call","params":[{"to":"0x1","to":"0x2"}]}',
      400,
    ],
    [
      "a key that another object or a string holds too",
      '[{"method":"eth_call","params":[{"method":"x"},"\\"method\\":"]},{"method":"eth_call"}]',
      200,
    ],
    [
      "a batch at the cap of listed methods",
      '[{"method":"eth_call"},{"method":"eth_chainId"}]',
      200,
    ],
  ])("answers %s on a JSON-RPC target with $2", async (_name, body, status) => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([
      target("l1", upstream.origin, { jsonRpc: { maxBatch: 2, methods: "eth_[A-Za-z0-9]+" } }),
    ])
    const content = new TextEncoder().encode(body)
    const sent = await send(gateway, request("https://l1.example", { content }))
    expect(sent.response?.status).toBe(status)
    expect(upstream.seen).toHaveLength(status === 200 ? 1 : 0)
  })

  it.each([
    "/api/../admin",
    "/api/%2e%2e/admin",
    "/api/.%2E/%2e%2e/x",
    "/api/./x",
    "/api/..",
    "/api/x/..",
    "/domain/../admin/status",
    "/domain/%2E%2e/status",
    "/api/a%2fb",
    "/api/a%2Fb",
    "/api/a%5cb",
    "/api/a%00",
    "/api/a%252e",
    "/api/%61",
    "/api//x",
    "/api/x/",
    "/api/x?",
    "/api/x?a=%2f",
    "/api/x?a='",
    "/api/a%zz",
    '/api/"<>',
    "/api/a|b",
    "/api/..;/admin",
    "/api/a;b",
    "/api/..%3B/admin",
    "/api/a%3bb",
  ])("refuses %s, a path URL parsing would change, before matching", async (path) => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway(
      [
        target(
          "node",
          { env: "UPSTREAM" },
          {
            routes: [
              { method: "POST", path: "/api/.*" },
              { method: "POST", path: "/domain/[^/]+/status" },
            ],
          },
        ),
      ],
      { env: { UPSTREAM: `${upstream.origin}/v2/secret-key/` } },
    )
    const sent = await send(gateway, request(NODE, { path }))
    expect(sent.response?.status).toBe(403)
    expect(upstream.seen).toHaveLength(0)
  })

  it("sends the upstream exactly the path it matched, under the base path", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway(
      [target("node", { env: "UPSTREAM" }, { routes: [{ method: "POST", path: "/api/.*" }] })],
      { env: { UPSTREAM: `${upstream.origin}/v2/secret-key/` } },
    )
    const paths = [
      "/api/a%20b",
      "/api/x.json",
      "/api/...",
      "/api/a:b@c=e,f",
      "/api/x?a=../b&c=/d?e",
      "/api/%E2%82%AC",
    ]
    for (const path of paths) {
      expect((await send(gateway, request(NODE, { path }))).response?.status).toBe(200)
    }
    expect(upstream.seen.map((s) => s.url)).toEqual(paths.map((p) => `/v2/secret-key${p}`))
  })

  it("refuses an encapsulated request over every target's cap before reading it", async () => {
    const gateway = await startGateway([
      target("node", "http://127.0.0.1:9", { maxRequestBytes: 1024 }),
    ])
    const sent = await post(gateway, new Uint8Array(65 * 1024 + 1))
    expect(sent.status).toBe(413)
  })

  it("refuses an unknown key id with the ohttp-key problem, and garbage with a bare 400", async () => {
    const gateway = await startGateway([target("node", "http://127.0.0.1:9")])
    const [config] = await keyList(gateway)
    const other = { ...config!, keyId: (config!.keyId + 1) % 256 }
    const sealed = await encapsulateRequest(other, encodeRequest(request(NODE)))
    const unknown = await post(gateway, sealed.encapsulated)
    expect(unknown.status).toBe(400)
    expect(unknown.contentType).toContain("application/problem+json")
    expect(JSON.parse(unknown.text).type).toBe(
      "https://iana.org/assignments/http-problem-types#ohttp-key",
    )
    const garbage = await post(gateway, Uint8Array.of(config!.keyId, 0, 0x10, 0, 1, 0, 1, 4, 5))
    expect(garbage).toMatchObject({ status: 400, text: "" })
  })
})

describe("upstream failures", () => {
  it("answers a fixed 504 when the target is slower than its timeout", async () => {
    const upstream = await startUpstream(async (_req, res) => {
      await sleep(1000)
      res.end("{}")
    })
    const gateway = await startGateway([target("node", upstream.origin, { timeoutMs: 100 })])
    const sent = await send(gateway, request(NODE))
    expect(sent.response).toMatchObject({ status: 504, headers: [REFUSED] })
    expect(sent.response?.content).toHaveLength(0)
  })

  it.each([
    [
      "declares a body over the cap",
      (res: import("node:http").ServerResponse) => res.end("x".repeat(2048)),
    ],
    [
      "streams a body over the cap",
      (res: import("node:http").ServerResponse) => {
        res.write("x".repeat(1000))
        res.end("x".repeat(1100))
      },
    ],
    [
      "redirects",
      (res: import("node:http").ServerResponse) => {
        res.writeHead(302, { location: "https://elsewhere.example/" }).end()
      },
    ],
  ])("answers a fixed 502 when the target %s", async (_name, reply) => {
    const upstream = await startUpstream((_req, res) => reply(res))
    const gateway = await startGateway([
      target("node", upstream.origin, { maxResponseBytes: 2000 }),
    ])
    const sent = await send(gateway, request(NODE))
    expect(sent.response).toMatchObject({ status: 502, headers: [REFUSED] })
  })

  it("answers a fixed 502 when the target cannot be reached", async () => {
    const gateway = await startGateway([target("node", await closedOrigin())])
    expect((await send(gateway, request(NODE))).response?.status).toBe(502)
  })

  it("answers 503 past the concurrency limit, and admits again once a request finishes", async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const upstream = await startUpstream(async (_req, res) => {
      await held
      res.end("{}")
    })
    const gateway = await startGateway([target("node", upstream.origin, { concurrency: 1 })])
    const first = send(gateway, request(NODE))
    while (upstream.seen.length === 0) await sleep(5)
    const second = await send(gateway, request(NODE))
    expect(second.response).toMatchObject({
      status: 503,
      headers: [REFUSED, ["retry-after", "1"]],
    })
    release()
    expect((await first).response?.status).toBe(200)
    expect((await send(gateway, request(NODE))).response?.status).toBe(200)
  })

  it("answers 429 past the target's rate, counting only admitted requests", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const gateway = await startGateway([
      target("node", upstream.origin, { ratePerMinute: 1, maxRequestBytes: 1024 }),
    ])
    const oversize = await send(gateway, request(NODE, { content: new Uint8Array(1025) }))
    expect(oversize.response?.status).toBe(413)
    expect((await send(gateway, request(NODE))).response?.status).toBe(200)
    const limited = await send(gateway, request(NODE))
    expect(limited.response?.status).toBe(429)
    expect(Number(new Map(limited.response?.headers).get("retry-after"))).toBeGreaterThan(0)
    expect(upstream.seen).toHaveLength(1)
  })

  it("counts each call of a batch toward the rate, and refuses whole a batch that would pass it", async () => {
    const upstream = await startUpstream((_req, res) => res.end("[]"))
    const gateway = await startGateway([
      target("l1", upstream.origin, { ratePerMinute: 5, jsonRpc: { maxBatch: 3 } }),
    ])
    const batch = (size: number) =>
      request("https://l1.example", {
        content: new TextEncoder().encode(JSON.stringify(Array(size).fill({ method: "eth_call" }))),
      })
    const statuses: (number | undefined)[] = []
    for (const size of [3, 3, 2, 1]) {
      statuses.push((await send(gateway, batch(size))).response?.status)
    }
    expect(statuses).toEqual([200, 429, 200, 429])
    expect(upstream.seen.map((s) => (JSON.parse(s.body.toString()) as unknown[]).length)).toEqual([
      3, 2,
    ])
  })
})

describe("keys", () => {
  it("lists the next key first and opens requests to both during a rotation", async () => {
    const upstream = await startUpstream((_req, res) => res.end("{}"))
    const current = await startGateway([target("node", upstream.origin)])
    const rotating = await startGateway([target("node", upstream.origin)], { next: NEXT_SEED })
    const [currentKey] = await keyList(current)
    const keys = await keyList(rotating)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toEqual(currentKey)
    expect(keys[0]!.keyId).not.toBe(currentKey!.keyId)
    for (const index of [0, 1]) {
      expect((await send(rotating, request(NODE), index)).response?.status).toBe(200)
    }
  })
})
