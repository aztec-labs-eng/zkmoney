import { readFile } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import type { Plugin } from "vite"

const MAX_BODY = 512 * 1024

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * The click-to-comment toolbar of a prototype session (the prototype skill). It mounts on every page
 * and relays each Send to the agent's webhook. The agent writes that URL, a bearer secret, to
 * `node_modules/.cache/prototype/webhook-url`; it is read on every Send and never reaches the page.
 */
export function prototypeToolbar(): Plugin {
  return {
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
      const webhookFile = path.join(server.config.root, "node_modules/.cache/prototype/webhook-url")
      const fail = (res: ServerResponse, status: number, message: string) => {
        server.config.logger.warn(`[prototype] Send failed (${status}): ${message}`)
        res.statusCode = status
        res.end(message)
      }
      const relay = async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== "POST") return fail(res, 405, "Send notes with POST")
        const webhook = (await readFile(webhookFile, "utf8").catch(() => "")).trim()
        if (!webhook)
          return fail(res, 503, "No agent is listening. Start a prototype session first.")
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
      }
      server.middlewares.use("/__prototype/notes", (req, res) => void relay(req, res))
    },
  }
}
