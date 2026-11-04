// @vitest-environment node
/** Which node client the wallet builds, and where its requests go. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletNode } from "../../src/platform/aztecNode"

const NODE = "https://node.test"
const ORIGIN = "https://zk.money"

let posts: { url: string; upstream: string | null }[]

beforeEach(() => {
  posts = []
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      posts.push({ url, upstream: new Headers(init.headers).get("X-Obsidion-Node-Upstream") })
      const batch = JSON.parse(String(init.body)) as { id: number }[]
      return Promise.resolve(
        Response.json(batch.map(({ id }) => ({ jsonrpc: "2.0", id, result: 3 }))),
      )
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function desktop(capabilities: string[]) {
  vi.stubEnv("VITE_DESKTOP_BUILD", "true")
  vi.stubGlobal("location", { origin: ORIGIN })
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/desktop/l1-submit", capabilities })
}

describe("walletNode", () => {
  it("with Tor on, sends each group to the launcher's /svc/node with the node in a header", async () => {
    desktop(["l1-proxy", "node-proxy", "tor"])
    const node = walletNode(NODE)

    await node.getBlockNumber()

    expect(posts).toEqual([{ url: `${ORIGIN}/svc/node/shared`, upstream: NODE }])
  })

  it("with Tor off, is one plain client to the node", async () => {
    desktop(["l1-proxy", "node-proxy"])
    await walletNode(NODE).getBlockNumber()

    expect(posts).toEqual([{ url: NODE, upstream: null }])
  })

  it("under a launcher without the node proxy, or in a browser build, talks to the node", async () => {
    desktop(["l1-proxy", "tor"])
    await walletNode(NODE).getBlockNumber()
    vi.unstubAllEnvs()
    desktop(["l1-proxy", "node-proxy", "tor"])
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    await walletNode(NODE).getBlockNumber()

    expect(posts.map((p) => p.url)).toEqual([NODE, NODE])
  })
})
