import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { createServer } from "vite"

const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
// The agent's webhook URL, a bearer secret. Read on every Send, so a new watch needs no restart.
const webhookFile = path.join(walletDir, "node_modules/.cache/prototype/webhook-url")
const MAX_BODY = 512 * 1024

const { values } = parseArgs({ options: { port: { type: "string", default: "5199" } } })

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** Mounts the feedback toolbar on every page and relays each Send to the agent's webhook. */
const prototype = {
  name: "wallet-prototype",
  apply: "serve",
  transformIndexHtml: () => [
    {
      tag: "script",
      attrs: { type: "module", src: "/scripts/prototype/toolbar.tsx" },
      injectTo: "body",
    },
  ],
  configureServer(server) {
    const fail = (res, status, message) => {
      server.config.logger.warn(`[prototype] Send failed (${status}): ${message}`)
      res.statusCode = status
      res.end(message)
    }
    server.middlewares.use("/__prototype/notes", async (req, res) => {
      if (req.method !== "POST") return fail(res, 405, "Send notes with POST")
      const webhook = (await readFile(webhookFile, "utf8").catch(() => "")).trim()
      if (!webhook) return fail(res, 503, "No agent is listening. Start a prototype session first.")
      const body = await readBody(req)
      if (!body) return fail(res, 413, "Feedback is too large to send")
      try {
        const reply = await fetch(webhook, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        })
        if (!reply.ok) return fail(res, 502, `The webhook answered ${reply.status}`)
        res.statusCode = 204
        res.end()
      } catch (error) {
        fail(res, 502, error instanceof Error ? error.message : String(error))
      }
    })
  },
}

const server = await createServer({
  root: walletDir,
  configFile: path.join(walletDir, "vite.config.ts"),
  server: { host: "127.0.0.1", port: Number(values.port), strictPort: true },
  plugins: [prototype],
})
await server.listen()
server.printUrls()
