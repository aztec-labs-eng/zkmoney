// @vitest-environment node
/** Which Aztec generation each node a page's config names runs, each asked once for the page. */
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it, vi } from "vitest"
import { nodeGenerations } from "../../../src/engine/page/nodeGenerations"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const config = {
  nodeUrl: "https://v6.rpc.example",
  nodeApiKey: "key",
  sourceRollupApiKey: "build-key",
  sourceRollups: [{ nodeUrl: "https://v6r.rpc.example" }, { nodeUrl: "https://v5r.rpc.example" }],
}

type Answer = { version: string; rollup?: string } | Error

/** A page's node reads over nodes that answer `answers` as it stands, and the clients it opened. */
function generations(answers: Record<string, Answer>) {
  const opened = vi.fn((url: string, _apiKey?: string) => ({
    getNodeInfo: async () => {
      const answer = answers[url]
      if (!answer || answer instanceof Error) throw answer ?? new Error(`no node at ${url}`)
      return {
        nodeVersion: answer.version,
        l1ContractAddresses: { rollupAddress: answer.rollup ?? "0x00" },
      }
    },
  }))
  const query = queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  })
  return { nodes: nodeGenerations(config, query, opened), opened }
}

const ACTIVE = { version: "6.0.0", rollup: "0x6000" }

describe("major", () => {
  it("reads the major version, whatever the patch or prefix", async () => {
    const { nodes } = generations({ "https://a.example": { version: "v5.0.0" } })
    await expect(nodes.major("https://a.example")).resolves.toBe("5")
  })

  it("asks a node once, and again after a failed read", async () => {
    const answers: Record<string, Answer> = { "https://b.example": new Error("down") }
    const { nodes, opened } = generations(answers)
    await expect(nodes.major("https://b.example")).rejects.toThrow("down")
    answers["https://b.example"] = { version: "5.2.0" }
    await expect(nodes.major("https://b.example")).resolves.toBe("5")
    await nodes.major("https://b.example")
    expect(opened).toHaveBeenCalledTimes(2)
  })
})

describe("isOther", () => {
  it("compares the source node's major version with the active node's", async () => {
    const { nodes } = generations({
      "https://v6.rpc.example": ACTIVE,
      "https://v5.rpc.example": { version: "5.2.0" },
      "https://v6b.rpc.example": { version: "6.1.0" },
    })
    await expect(nodes.isOther("https://v5.rpc.example")).resolves.toBe(true)
    await expect(nodes.isOther("https://v6b.rpc.example")).resolves.toBe(false)
  })

  it("sends the active node its own key and a source node the build's", async () => {
    const { nodes, opened } = generations({
      "https://v6.rpc.example": ACTIVE,
      "https://v5.rpc.example": { version: "5.2.0" },
    })
    await nodes.isOther("https://v5.rpc.example")
    expect(opened).toHaveBeenCalledWith("https://v6.rpc.example", "key")
    expect(opened).toHaveBeenCalledWith("https://v5.rpc.example", "build-key")
  })
})

describe("retiredMajor", () => {
  it("names the major of a source rollup on another generation, and nothing for the active one", async () => {
    const { nodes } = generations({
      "https://v6.rpc.example": ACTIVE,
      "https://v6r.rpc.example": { version: "6.1.0", rollup: "0x6666" },
      "https://v5r.rpc.example": { version: "5.2.0", rollup: "0x5555" },
    })
    await expect(nodes.retiredMajor("0x5555")).resolves.toBe("5")
    await expect(nodes.retiredMajor("0x6666")).resolves.toBeUndefined()
    await expect(nodes.retiredMajor("0x7777")).resolves.toBeUndefined()
  })

  it("still names the source rollup's major when the active node does not answer", async () => {
    const { nodes } = generations({
      "https://v6.rpc.example": new Error("down"),
      "https://v6r.rpc.example": { version: "6.1.0", rollup: "0x6666" },
      "https://v5r.rpc.example": { version: "5.2.0", rollup: "0x5555" },
    })
    await expect(nodes.retiredMajor("0x5555")).resolves.toBe("5")
  })

  it("rejects when a source node does not answer and no other names the rollup", async () => {
    const { nodes } = generations({
      "https://v6.rpc.example": ACTIVE,
      "https://v6r.rpc.example": { version: "6.1.0", rollup: "0x6666" },
      "https://v5r.rpc.example": new Error("down"),
    })
    await expect(nodes.retiredMajor("0x5555")).rejects.toMatchObject({
      name: "WalletError",
      code: "unknown",
      detail: "down",
    })
  })

  it("names the major once another source node names the rollup, whatever one fails", async () => {
    const { nodes } = generations({
      "https://v6.rpc.example": ACTIVE,
      "https://v6r.rpc.example": new Error("down"),
      "https://v5r.rpc.example": { version: "5.2.0", rollup: "0x5555" },
    })
    await expect(nodes.retiredMajor("0x5555")).resolves.toBe("5")
  })
})
