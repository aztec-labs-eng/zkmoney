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

let posts: { url: string; body: RpcBody[] }[]

beforeEach(() => {
  posts = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const parsed = JSON.parse(init.body as string) as RpcBody | RpcBody[]
      const body = Array.isArray(parsed) ? parsed : [parsed]
      posts.push({ url: String(url), body })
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

  it("in the Desktop build, keeps one transport per RPC and group", () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    expect(l1Transport(config, SHARED)).toBe(l1Transport(config, SHARED))
    expect(l1Transport(config, SHARED)).not.toBe(l1Transport(config, depositGroup(A)))
    expect(l1Transport({ ...config, l1RpcUrl: `${RPC}/2` }, SHARED)).not.toBe(
      l1Transport(config, SHARED),
    )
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
