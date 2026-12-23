import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import express from "express"

import {
  createDocsMcpRouter,
  createDocsSource,
  docsLlmsFullUrl,
  parseLlmsFull,
  searchDocs,
} from "../../src/routes/docsMcp.js"

const LLMS_FULL = [
  "<!-- https://docs.zk.money/docs -->\n\n# Overview\n\nzk.money is a private wallet.\n",
  "<!-- https://docs.zk.money/docs/fees -->\n\n# Fees\n\nA deposit costs $0.40.\n\n| Fee | Amount |\n| --- | --- |\n| Deposit | $0.40 |\n",
  "<!-- https://docs.zk.money/terms -->\n\n# Terms of Use\n\nPlease read these terms.\n",
].join("\n---\n\n")

const PAGES = parseLlmsFull(LLMS_FULL)

describe("the docs source", () => {
  it("splits llms-full.txt into pages, keeping tables and dropping the separators", () => {
    expect(PAGES.map(({ url, title }) => ({ url, title }))).toEqual([
      { url: "https://docs.zk.money/docs", title: "Overview" },
      { url: "https://docs.zk.money/docs/fees", title: "Fees" },
      { url: "https://docs.zk.money/terms", title: "Terms of Use" },
    ])
    expect(PAGES[1].markdown).toContain("| --- | --- |")
    expect(PAGES[1].markdown.endsWith("| Deposit | $0.40 |")).toBe(true)
  })

  it("reads the tier's docs site", () => {
    expect(docsLlmsFullUrl({ OBSIDION_TIER: "prod" })).toBe("https://docs.zk.money/llms-full.txt")
    expect(docsLlmsFullUrl({ OBSIDION_TIER: "staging" })).toBe(
      "https://docs.staging.zk.money/llms-full.txt",
    )
  })

  it("caches the docs, and keeps the last good copy when a fetch fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.useFakeTimers()
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(LLMS_FULL))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
    const docs = createDocsSource("https://docs.example/llms-full.txt", fetcher)
    expect(await docs()).toHaveLength(3)
    expect(await docs()).toHaveLength(3)
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(11 * 60_000)
    expect(await docs()).toHaveLength(3)
    expect(fetcher).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})

describe("search", () => {
  it("returns pages holding every word, title matches first", () => {
    expect(searchDocs(PAGES, "deposit").map((page) => page.title)).toEqual(["Fees"])
    expect(searchDocs(PAGES, "private wallet").map((page) => page.title)).toEqual(["Overview"])
    expect(searchDocs(PAGES, "private terms")).toEqual([])
    expect(searchDocs(PAGES, "  ")).toEqual([])
  })
})

describe("POST /v1/docs/mcp", () => {
  let server: Server
  let baseUrl: string

  beforeAll(async () => {
    const app = express()
    app.use(express.json())
    app.use(
      "/v1/docs/mcp",
      createDocsMcpRouter(async () => PAGES),
    )
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve())
    })
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  const rpc = async (body: unknown) => {
    const res = await fetch(`${baseUrl}/v1/docs/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: res.status === 202 ? undefined : await res.json() }
  }
  const call = (id: number, name: string, args: unknown) =>
    rpc({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })

  it("initializes with the client's protocol version, or the latest it knows", async () => {
    const known = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    })
    expect(known.body.result.protocolVersion).toBe("2025-06-18")
    expect(known.body.result.capabilities).toEqual({ tools: {} })
    const unknown = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    })
    expect(unknown.body.result.protocolVersion).toBe("2025-11-25")
  })

  it("accepts a notification with no reply", async () => {
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202)
  })

  it("lists the two tools", async () => {
    const { body } = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" })
    expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "search_docs",
      "read_doc",
    ])
  })

  it("searches, returning each page's URL and an excerpt", async () => {
    const { body } = await call(4, "search_docs", { query: "deposit" })
    expect(body.result.content[0].text).toBe(
      "## Fees\nhttps://docs.zk.money/docs/fees\nA deposit costs $0.40.",
    )
  })

  it("reads a page by URL, path, or markdown URL", async () => {
    for (const url of [
      "https://docs.zk.money/docs/fees",
      "/docs/fees",
      "/docs/fees.md",
      "/docs/fees/",
      "https://docs.zk.money/docs/fees#tag",
    ]) {
      const { body } = await call(5, "read_doc", { url })
      expect(body.result.content[0].text).toMatch(/^# Fees/)
    }
    const overview = await call(6, "read_doc", { url: "https://docs.zk.money/" })
    expect(overview.body.result.content[0].text).toMatch(/^# Overview/)
  })

  it("answers a missing page as a tool error that points to search", async () => {
    const { body } = await call(7, "read_doc", { url: "/docs/nothing" })
    expect(body.result.isError).toBe(true)
    expect(body.result.content[0].text).toContain("search_docs")
  })

  it("rejects bad arguments, unknown tools and unknown methods", async () => {
    expect((await call(8, "search_docs", {})).body.error.code).toBe(-32602)
    expect((await call(9, "delete_docs", {})).body.error.code).toBe(-32602)
    expect((await rpc({ jsonrpc: "2.0", id: 10, method: "resources/list" })).body.error.code).toBe(
      -32601,
    )
    const invalid = await rpc({ id: 11, method: "ping" })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error.code).toBe(-32600)
  })

  it("reports unavailable docs as a tool error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const app = express()
    app.use(express.json())
    app.use(
      "/mcp",
      createDocsMcpRouter(async () => {
        throw new Error("offline")
      }),
    )
    const down = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s))
    })
    const res = await fetch(`http://127.0.0.1:${(down.address() as AddressInfo).port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "search_docs", arguments: { query: "fees" } },
      }),
    })
    const body = await res.json()
    await new Promise<void>((resolve) => down.close(() => resolve()))
    expect(body.result.isError).toBe(true)
  })

  it("answers GET with 405, since there is no stream to open", async () => {
    const res = await fetch(`${baseUrl}/v1/docs/mcp`)
    expect(res.status).toBe(405)
    expect(res.headers.get("allow")).toBe("POST")
  })
})
