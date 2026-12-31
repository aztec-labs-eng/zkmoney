import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import { metricsEnvironment } from "../environment.js"

/**
 * A read-only MCP server over the zk.money docs, so AI agents can search and read them as tools.
 * Stateless Streamable HTTP: each POST carries one JSON-RPC message and gets one JSON reply. The
 * docs come from the docs site's llms-full.txt, so this serves only what the site already publishes.
 */

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const CACHE_MS = 10 * 60_000
const SEARCH_RESULTS = 5

/** The tier's docs site: production serves docs.zk.money, every other tier the staging docs. */
export function docsLlmsFullUrl(env: NodeJS.ProcessEnv = process.env): string {
  const host = metricsEnvironment(env) === "production" ? "docs.zk.money" : "docs.staging.zk.money"
  return `https://${host}/llms-full.txt`
}

export type DocPage = { url: string; title: string; markdown: string }

/** Splits llms-full.txt into pages. Each page starts with a `<!-- <url> -->` line. */
export function parseLlmsFull(text: string): DocPage[] {
  const parts = text.split(/^<!-- (https?:\/\/\S+) -->$/m)
  const pages: DocPage[] = []
  for (let i = 1; i < parts.length; i += 2) {
    const markdown = parts[i + 1].replace(/\n---\n\s*$/, "").trim()
    const title = /^# (.+)$/m.exec(markdown)?.[1] ?? parts[i]
    pages.push({ url: parts[i], title, markdown })
  }
  return pages
}

/** Pages holding every word of the query, most matches first, title matches weighted. */
export function searchDocs(pages: DocPage[], query: string): DocPage[] {
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((word) => word.length > 1)
  if (words.length === 0) return []
  const count = (text: string, word: string) => text.split(word).length - 1
  return pages
    .map((page) => {
      const title = page.title.toLowerCase()
      const body = page.markdown.toLowerCase()
      if (!words.every((word) => body.includes(word))) return { page, score: 0 }
      const score = words.reduce(
        (sum, word) => sum + count(body, word) + 10 * count(title, word),
        0,
      )
      return { page, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SEARCH_RESULTS)
    .map(({ page }) => page)
}

/** The first paragraph that holds a query word, flattened, for a search result. */
function snippet(page: DocPage, query: string): string {
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((word) => word.length > 1)
  const paragraphs = page.markdown.split(/\n\s*\n/).filter((block) => !block.startsWith("#"))
  const hit = paragraphs.find((block) => words.some((word) => block.toLowerCase().includes(word)))
  const flat = (hit ?? paragraphs[0] ?? "").replace(/\s+/g, " ").trim()
  return flat.length > 240 ? `${flat.slice(0, 240).replace(/\s+\S*$/, "")}…` : flat
}

/** Fetches and caches the docs. A failed fetch keeps serving the last good copy. */
export function createDocsSource(llmsFullUrl: string, fetcher: typeof fetch = fetch) {
  let cached: { pages: DocPage[]; at: number } | undefined
  return async (): Promise<DocPage[]> => {
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.pages
    try {
      const response = await fetcher(llmsFullUrl)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      cached = { pages: parseLlmsFull(await response.text()), at: Date.now() }
    } catch (error) {
      if (!cached) throw error
      console.warn(`[docs-mcp] keeping the cached docs: ${String(error)}`)
    }
    return cached.pages
  }
}

const TOOLS = [
  {
    name: "search_docs",
    description:
      "Search the zk.money docs. Returns up to 5 pages with their URLs and a matching excerpt.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to search for" } },
      required: ["query"],
    },
  },
  {
    name: "read_doc",
    description: "Read one zk.money docs page as markdown, by its URL or path, like /docs/fees.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "The page URL or path" } },
      required: ["url"],
    },
  },
]

const Message = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})
const SearchArgs = z.object({ query: z.string().min(1).max(200) })
const ReadArgs = z.object({ url: z.string().min(1).max(300) })

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }
const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError } : {}),
})

class InvalidParams extends Error {}

async function callTool(name: unknown, args: unknown, docs: () => Promise<DocPage[]>) {
  if (name === "search_docs") {
    const parsed = SearchArgs.safeParse(args)
    if (!parsed.success) throw new InvalidParams("search_docs needs a query")
    const hits = searchDocs(await docs(), parsed.data.query)
    if (hits.length === 0) return text(`No docs page matches "${parsed.data.query}".`)
    return text(
      hits
        .map((page) => `## ${page.title}\n${page.url}\n${snippet(page, parsed.data.query)}`)
        .join("\n\n"),
    )
  }
  if (name === "read_doc") {
    const parsed = ReadArgs.safeParse(args)
    if (!parsed.success) throw new InvalidParams("read_doc needs a url")
    const path =
      parsed.data.url
        .replace(/^https?:\/\/[^/]+/, "")
        .replace(/[?#].*$/, "")
        .replace(/(\.md|\/)$/, "") || "/docs"
    const page = (await docs()).find((candidate) => new URL(candidate.url).pathname === path)
    if (!page) return text(`No docs page at ${parsed.data.url}. Use search_docs to find one.`, true)
    return text(page.markdown)
  }
  throw new InvalidParams(`Unknown tool: ${String(name)}`)
}

// Public and ungated, like the waitlist: this guards the service, not each visitor.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Docs MCP server at capacity" },
})

export function createDocsMcpRouter(docs: () => Promise<DocPage[]>): Router {
  const router = Router()

  // Stateless: there is no server-to-client stream to open.
  router.get("/", (_req, res) => {
    res.set("allow", "POST").status(405).end()
  })

  router.post("/", globalLimiter, async (req, res) => {
    const parsed = Message.safeParse(req.body)
    if (!parsed.success) {
      res
        .status(400)
        .json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } })
      return
    }
    const { id, method, params } = parsed.data
    // A notification gets no reply.
    if (id === undefined) {
      res.status(202).end()
      return
    }
    const reply = (result: unknown) => res.json({ jsonrpc: "2.0", id, result })
    const fail = (code: number, message: string) =>
      res.json({ jsonrpc: "2.0", id, error: { code, message } })

    try {
      switch (method) {
        case "initialize": {
          const requested = params?.protocolVersion
          return reply({
            protocolVersion:
              typeof requested === "string" && PROTOCOL_VERSIONS.includes(requested)
                ? requested
                : PROTOCOL_VERSIONS[0],
            capabilities: { tools: {} },
            serverInfo: { name: "zk.money docs", version: "1.0.0" },
            instructions:
              "Search and read the zk.money docs. Fees and limits change: read them from the docs, not from memory.",
          })
        }
        case "ping":
          return reply({})
        case "tools/list":
          return reply({ tools: TOOLS })
        case "tools/call":
          return reply(await callTool(params?.name, params?.arguments, docs))
        default:
          return fail(-32601, `Method not found: ${method}`)
      }
    } catch (error) {
      if (error instanceof InvalidParams) return fail(-32602, error.message)
      console.warn(`[docs-mcp] ${method} failed: ${String(error)}`)
      return reply(text("The zk.money docs are unavailable right now. Try again shortly.", true))
    }
  })

  return router
}
