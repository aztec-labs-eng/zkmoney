// @vitest-environment node
/** Which node client the wallet builds, and where its requests go. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletNode } from "../../src/platform/aztecNode"

const NODE = "https://node.test"
const ORIGIN = "https://zk.money"

let posts: { url: string; upstream: string | null; group: string | null }[]

beforeEach(() => {
  posts = []
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      const headers = new Headers(init.headers)
      posts.push({
        url,
        upstream: headers.get("X-Obsidion-Node-Upstream"),
        group: headers.get("X-Obsidion-Node-Group"),
      })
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
  it("with Tor on, posts to /svc/node with the node and the group in headers, not the URL", async () => {
    desktop(["l1-proxy", "node-proxy", "tor"])
    const node = walletNode(NODE)

    await node.getBlockNumber()

    expect(posts).toEqual([{ url: `${ORIGIN}/svc/node`, upstream: NODE, group: "shared" }])
  })

  it("with Tor off, without the node proxy, or in a browser build, is one plain client", async () => {
    desktop(["l1-proxy", "node-proxy"])
    await walletNode(NODE).getBlockNumber()
    desktop(["l1-proxy", "tor"])
    await walletNode(NODE).getBlockNumber()
    desktop(["l1-proxy", "node-proxy", "tor"])
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    await walletNode(NODE).getBlockNumber()

    expect(posts).toEqual(Array(3).fill({ url: NODE, upstream: null, group: null }))
  })
})
