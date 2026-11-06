// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { erc20Abi, type Address } from "viem"
import { foundry } from "viem/chains"
import { l1ApartClient } from "../../src/config/oxideTuple"
import type { WebWalletConfig } from "../../src/config/env"

/** The Desktop build, with the launcher's Tor setting on. */
function torOn() {
  vi.stubEnv("VITE_DESKTOP_BUILD", "true")
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit", capabilities: ["tor"] })
}

const config = { l1RpcUrl: "http://l1.test/rpc", l1Chain: foundry } as unknown as WebWalletConfig
const TOKEN = "0x00000000000000000000000000000000000000a1" as Address
const owners = [1, 2, 3, 4].map((i) => `0x${i.toString(16).padStart(40, "0")}` as Address)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("l1ApartClient", () => {
  it("with Tor on in the Desktop build, sends each read alone, unfolded, started at least 200 ms apart", async () => {
    torOn()
    vi.useFakeTimers()
    const posts: { at: number; body: { id: number; params: [{ to: string }] }[] }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const parsed = JSON.parse(init.body as string)
        const body = Array.isArray(parsed) ? parsed : [parsed]
        posts.push({ at: Date.now(), body })
        const answers = body.map(({ id }) => ({
          jsonrpc: "2.0",
          id,
          result: `0x${"0".repeat(64)}`,
        }))
        return Response.json(Array.isArray(parsed) ? answers : answers[0])
      }),
    )
    const client = l1ApartClient(config)
    const reads = Promise.all(
      owners.map((owner) =>
        client.readContract({
          address: TOKEN,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [owner],
        }),
      ),
    )
    await vi.advanceTimersByTimeAsync(5_000)
    await reads

    expect(posts).toHaveLength(owners.length)
    expect(posts.every((p) => p.body.length === 1 && p.body[0]!.params[0].to === TOKEN)).toBe(true)
    const starts = posts.map((p) => p.at)
    starts.slice(1).forEach((at, i) => expect(at - starts[i]!).toBeGreaterThanOrEqual(200))
  })

  it("in a browser build, folds reads into Multicall3", () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    expect(l1ApartClient(config).batch?.multicall).toBeTruthy()
  })
})
