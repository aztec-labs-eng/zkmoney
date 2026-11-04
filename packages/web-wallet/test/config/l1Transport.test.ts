// @vitest-environment node
/** What leaves for the L1 RPC when reads of two groups are made in the same tick. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient, TimeoutError, type Address } from "viem"
import { foundry } from "viem/chains"
import { l1Transport, type WebWalletConfig } from "../../src/config/env"
import { depositGroup, SHARED, type IsolationGroup } from "../../src/config/isolation"

/** The Desktop build, with the launcher's Tor setting on. */
function torOn() {
  vi.stubEnv("VITE_DESKTOP_BUILD", "true")
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit", capabilities: ["tor"] })
}

const RPC = "http://l1.test/rpc"
const A = "0x00000000000000000000000000000000000000a1" as Address
const B = "0x00000000000000000000000000000000000000b2" as Address
const C = "0x00000000000000000000000000000000000000c3" as Address

interface RpcBody {
  id: number
  method: string
  params: unknown[]
}

let posts: { url: string; upstream: string | null; redirect?: RequestRedirect; body: RpcBody[] }[]

beforeEach(() => {
  posts = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const parsed = JSON.parse(init.body as string) as RpcBody | RpcBody[]
      const body = Array.isArray(parsed) ? parsed : [parsed]
      const upstream = new Headers(init.headers).get("X-Obsidion-L1-Upstream")
      posts.push({ url: String(url), upstream, redirect: init.redirect, body })
      const answers = body.map(({ id }) => ({ jsonrpc: "2.0", id, result: "0x1" }))
      return new Response(JSON.stringify(Array.isArray(parsed) ? answers : answers[0]), {
        headers: { "Content-Type": "application/json" },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const config = { l1RpcUrl: RPC } as WebWalletConfig

const client = (group?: IsolationGroup) =>
  createPublicClient({ chain: foundry, transport: l1Transport(config, group) })

/** Two reads on A's group client, and one each about B and C in clients made without a group. */
async function sameTick() {
  const a = client(depositGroup(A))
  await Promise.all([
    a.getBalance({ address: A }),
    a.getTransactionCount({ address: A }),
    client().getBalance({ address: B }),
    client().getBalance({ address: C }),
  ])
}

const named = (body: RpcBody[]) =>
  new Set(body.map((r) => String((r.params[0] as string).toLowerCase())))

describe("l1Transport", () => {
  it("with Tor on in the Desktop build, sends each group, and each client made without one, in its own batch", async () => {
    torOn()
    await sameTick()

    expect(posts).toHaveLength(3)
    expect(posts.every((p) => p.url === RPC)).toBe(true)
    expect(posts.map((p) => [...named(p.body)]).sort()).toEqual([[A], [B], [C]])
    expect(posts.find((p) => named(p.body).has(A))!.body).toHaveLength(2)
  })

  it("with Tor on in the Desktop build, keeps a caller's signaled request out of other groups' batches", async () => {
    torOn()
    const signal = new AbortController().signal
    const a = l1Transport(config, depositGroup(A))({ chain: foundry, retryCount: 0 })
    const b = l1Transport(config, depositGroup(B))({ chain: foundry, retryCount: 0 })
    await Promise.all([
      a.request({ method: "eth_getBalance", params: [A, "latest"] }, { signal }),
      b.request({ method: "eth_getBalance", params: [B, "latest"] }, { signal }),
      b.request({ method: "eth_getBalance", params: [B, "latest"] }),
    ])

    expect(posts.every((p) => named(p.body).size === 1)).toBe(true)
    expect(posts.map((p) => [...named(p.body)]).sort()).toEqual([[A], [B], [B]])
  })

  it("with Tor on in the Desktop build, sends a refused request once", async () => {
    torOn()
    const refused = vi.fn(async () => new Response("", { status: 403 }))
    vi.stubGlobal("fetch", refused)
    await expect(client(depositGroup(A)).getBalance({ address: A })).rejects.toThrow()
    expect(refused).toHaveBeenCalledTimes(1)
  })

  /** A fetch that answers no headers. */
  const noHeaders = (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    )
  /** A fetch that answers headers, then stalls partway through the body. */
  const stalledBody = async (_url: string, init: RequestInit) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'))
          init.signal!.addEventListener("abort", () => c.error(init.signal!.reason))
        },
      }),
      { headers: { "Content-Type": "application/json" } },
    )

  it.each([
    ["no headers", noHeaders],
    ["headers but a stalled body", stalledBody],
  ])(
    "with Tor on in the Desktop build, gives up at the timeout on a server that sends %s",
    async (_, fake) => {
      torOn()
      vi.useFakeTimers()
      try {
        vi.stubGlobal("fetch", vi.fn(fake))
        const transport = l1Transport(config, depositGroup(A))({ chain: foundry, retryCount: 0 })
        const read = transport.request({ method: "eth_getBalance", params: [A, "latest"] })
        const settled = expect(read).rejects.toSatisfy(
          (e) => e instanceof TimeoutError && !e.message.toLowerCase().includes(A.slice(2)),
        )
        await vi.advanceTimersByTimeAsync(14_999)
        await vi.advanceTimersByTimeAsync(1)
        await settled
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each([
    ["a browser build", () => vi.stubEnv("VITE_DESKTOP_BUILD", "")],
    [
      "the Desktop build with Tor off",
      () => {
        vi.stubEnv("VITE_DESKTOP_BUILD", "true")
        vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", {
          l1SubmitPath: "/l1-submit",
          capabilities: [],
        })
      },
    ],
  ])("in %s, sends every group in one batch", async (_, build) => {
    build()
    await sameTick()

    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe(RPC)
    expect(posts[0]!.body.map((r) => r.method)).toEqual([
      "eth_getBalance",
      "eth_getTransactionCount",
      "eth_getBalance",
      "eth_getBalance",
    ])
  })
})

describe("l1Transport under the launcher's /svc/l1 proxy", () => {
  const ORIGIN = "https://wallet.test"

  function underLauncher(capabilities: string[]) {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    vi.stubGlobal("location", { origin: ORIGIN })
    vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", {
      l1SubmitPath: "/desktop/l1-submit",
      capabilities,
    })
  }

  const hang = () =>
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    )

  it("sends each group, and each client made without one, to its own path, with the RPC in a header", async () => {
    underLauncher(["recheck", "l1-proxy"])
    await sameTick()

    expect(posts).toHaveLength(3)
    const paths = posts.map((p) => p.url.slice(`${ORIGIN}/svc/l1/`.length))
    expect(paths).toContain(`deposit:${A}`)
    expect(paths.filter((p) => /^once:[0-9a-f]{16}$/.test(p))).toHaveLength(2)
    expect(new Set(paths).size).toBe(3)
    expect(posts.every((p) => p.upstream === RPC && p.redirect === "error")).toBe(true)
    expect(posts.find((p) => p.url.endsWith(A))!.body).toHaveLength(2)
  })

  it("names the baked RPC `default`", async () => {
    underLauncher(["l1-proxy"])
    vi.stubEnv("VITE_L1_RPC_URL", `${RPC}/baked`)
    const transport = l1Transport({ l1RpcUrl: `${RPC}/baked` } as WebWalletConfig, SHARED)
    await transport({ chain: foundry, retryCount: 0 }).request({ method: "eth_chainId" })

    expect(posts.map((p) => [p.url, p.upstream])).toEqual([[`${ORIGIN}/svc/l1/shared`, "default"]])
  })

  it("keeps the group out of errors", async () => {
    underLauncher(["l1-proxy"])
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Tor is not connected", { status: 503 })),
    )
    const refused = l1Transport(config, depositGroup(A))({ chain: foundry, retryCount: 0 })
    const refusal = await refused
      .request({ method: "eth_getBalance", params: [A, "latest"] })
      .catch((error: unknown) => error as Error)
    expect(refusal).toBeInstanceOf(Error)
    expect((refusal as Error).message).not.toMatch(/deposit/i)

    vi.useFakeTimers()
    try {
      vi.stubGlobal("fetch", hang())
      const timedOut = l1Transport(config, depositGroup(B))({ chain: foundry, retryCount: 0 })
      const read = timedOut.request({ method: "eth_getBalance", params: [B, "latest"] })
      const settled = expect(read).rejects.toSatisfy(
        (error: unknown) => error instanceof TimeoutError && !/deposit/i.test(error.message),
      )
      await vi.advanceTimersByTimeAsync(15_000)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it("with Tor on, allows 30 s per request", async () => {
    underLauncher(["l1-proxy", "tor"])
    vi.useFakeTimers()
    try {
      vi.stubGlobal("fetch", hang())
      const tor = { l1RpcUrl: `${RPC}/tor` } as WebWalletConfig
      const transport = l1Transport(tor, depositGroup(A))({ chain: foundry, retryCount: 0 })
      const read = transport.request({ method: "eth_getBalance", params: [A, "latest"] })
      let timedOut = false
      const settled = expect(read)
        .rejects.toBeInstanceOf(TimeoutError)
        .then(() => (timedOut = true))
      await vi.advanceTimersByTimeAsync(29_999)
      expect(timedOut).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })
})
