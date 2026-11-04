// @vitest-environment node
/** What leaves for the L1 RPC when reads of two groups are made in the same tick. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient, TimeoutError, type Address } from "viem"
import { foundry } from "viem/chains"
import { l1Transport, type WebWalletConfig } from "../../src/config/env"
import { depositGroup, SHARED, type IsolationGroup } from "../../src/config/isolation"

const RPC = "http://l1.test/rpc"
const A = "0x00000000000000000000000000000000000000a1" as Address
const B = "0x00000000000000000000000000000000000000b2" as Address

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

const client = (group: IsolationGroup) =>
  createPublicClient({ chain: foundry, transport: l1Transport(config, group) })

/** Two reads about A in its group and one about B in its own, all in one tick. */
async function sameTick() {
  const a = client(depositGroup(A))
  const b = client(depositGroup(B))
  await Promise.all([
    a.getBalance({ address: A }),
    a.getTransactionCount({ address: A }),
    b.getBalance({ address: B }),
  ])
}

const named = (body: RpcBody[]) =>
  new Set(body.map((r) => String((r.params[0] as string).toLowerCase())))

describe("l1Transport", () => {
  it("in the Desktop build, sends each group in a batch of its own", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    await sameTick()

    expect(posts).toHaveLength(2)
    expect(posts.every((p) => p.url === RPC)).toBe(true)
    expect(posts.map((p) => [...named(p.body)]).sort()).toEqual([[A], [B]])
    expect(posts.find((p) => named(p.body).has(A))!.body).toHaveLength(2)
  })

  it("in the Desktop build, keeps a caller's signalled request out of other groups' batches", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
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

  it("in the Desktop build, gives up on an unanswered request at the timeout", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) =>
              init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
            ),
        ),
      )
      const transport = l1Transport(config, depositGroup(A))({ chain: foundry, retryCount: 0 })
      const read = transport.request({ method: "eth_getBalance", params: [A, "latest"] })
      const settled = expect(read).rejects.toBeInstanceOf(TimeoutError)
      await vi.advanceTimersByTimeAsync(14_999)
      await vi.advanceTimersByTimeAsync(1)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it("in a browser build, sends every group in the one batch it sends today", async () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    await sameTick()

    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe(RPC)
    expect(posts[0]!.body.map((r) => r.method)).toEqual([
      "eth_getBalance",
      "eth_getTransactionCount",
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

  it("sends each group to its own path, with the RPC in a header", async () => {
    underLauncher(["recheck", "l1-proxy"])
    await sameTick()

    expect(posts).toHaveLength(2)
    expect(posts.map((p) => p.url).sort()).toEqual([
      `${ORIGIN}/svc/l1/deposit:${A}`,
      `${ORIGIN}/svc/l1/deposit:${B}`,
    ])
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
  })

  /** Every field of an error and its causes, as an error report or analytics event might copy. */
  const reportable = (error: unknown) => {
    const fields: unknown[] = []
    for (let e: unknown = error; e instanceof Error; e = e.cause) {
      fields.push(e.message, e.stack, e.name, ...Object.values(e))
    }
    return JSON.stringify(fields)
  }
  const expectNoGroup = (error: unknown) => {
    const text = reportable(error)
    expect(text).toContain("/svc/l1")
    expect(text).not.toMatch(/deposit/i)
    expect(text.toLowerCase()).not.toContain(A.toLowerCase())
  }

  it("keeps the group out of every field of a refusal", async () => {
    underLauncher(["l1-proxy", "tor"])
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Tor is not connected", { status: 503 })),
    )
    const error = await l1Transport(
      config,
      depositGroup(A),
    )({ chain: foundry, retryCount: 0 })
      .request({ method: "eth_chainId" })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expectNoGroup(error)
  })

  it("keeps the group out of every field of a timeout", async () => {
    underLauncher(["l1-proxy", "tor"])
    vi.useFakeTimers()
    try {
      vi.stubGlobal("fetch", hang())
      const read = l1Transport(
        config,
        depositGroup(A),
      )({ chain: foundry, retryCount: 0 })
        .request({ method: "eth_chainId" })
        .catch((caught: unknown) => caught)
      await vi.advanceTimersByTimeAsync(30_000)
      const error = await read
      expect(error).toBeInstanceOf(TimeoutError)
      expectNoGroup(error)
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
      const transport = l1Transport(tor, SHARED)({ chain: foundry, retryCount: 0 })
      const read = transport.request({ method: "eth_chainId" })
      const settled = expect(read).rejects.toBeInstanceOf(TimeoutError)
      await vi.advanceTimersByTimeAsync(29_999)
      await expect(Promise.race([read, Promise.resolve("pending")])).resolves.toBe("pending")
      await vi.advanceTimersByTimeAsync(1)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })
})
