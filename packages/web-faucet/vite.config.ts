import { existsSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, loadEnv, type Plugin, type ViteDevServer } from "vite"
import { BASIC_AUTH_CHALLENGE, gateBasicAuth } from "./api/_lib/basicAuth.js"

const ROOT = fileURLToPath(new URL(".", import.meta.url))
const ROUTE = /^[a-z0-9/_-]+$/

type DevResponse = ServerResponse & {
  status(code: number): DevResponse
  json(body: unknown): DevResponse
  redirect(status: number, location: string): DevResponse
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return undefined
  const raw = Buffer.concat(chunks).toString("utf8")
  if (!req.headers["content-type"]?.startsWith("application/json")) return raw
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

async function invoke(
  server: ViteDevServer,
  route: string,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const url = new URL(req.url ?? "/", "http://localhost")
  const query: Record<string, string | string[]> = {}
  for (const [key, value] of url.searchParams) {
    const prior = query[key]
    query[key] = prior === undefined ? value : [...(Array.isArray(prior) ? prior : [prior]), value]
  }
  // The dev server is plain http; on Vercel the platform sets this header.
  req.headers["x-forwarded-proto"] ??= "http"
  const vreq = Object.assign(req, { query, body: await readBody(req) })
  const vres = Object.assign(res, {
    status(code: number) {
      res.statusCode = code
      return vres
    },
    json(body: unknown) {
      res.setHeader("Content-Type", "application/json")
      res.end(JSON.stringify(body))
      return vres
    },
    redirect(status: number, location: string) {
      res.statusCode = status
      res.setHeader("Location", location)
      res.end()
      return vres
    },
  }) as DevResponse
  const mod = await server.ssrLoadModule(`/api/${route}.ts`)
  await mod.default(vreq, vres)
}

// Serves the api/ Vercel functions from the Vite dev server itself, so `pnpm dev`
// is the only process local dev needs. Mirrors the /auth/google/callback rewrite
// from vercel.json and loads .env.local into process.env like Vercel does.
function devApi(): Plugin {
  return {
    name: "dev-api",
    apply: "serve",
    config(config, { mode }) {
      if (process.env.VITEST) return
      const env = loadEnv(mode, config.root ?? ROOT, "")
      for (const [key, value] of Object.entries(env)) process.env[key] ??= value
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        let url: URL
        try {
          // Same site-wide basic-auth gate the Vercel edge middleware applies.
          const { verdict, setCookie } = await gateBasicAuth(req.headers)
          if (verdict === "challenge") {
            res.statusCode = 401
            res.setHeader("WWW-Authenticate", BASIC_AUTH_CHALLENGE)
            res.end("Authentication required")
            return
          }
          if (setCookie) res.appendHeader("Set-Cookie", setCookie)
          url = new URL(req.url ?? "/", "http://localhost")
        } catch (err) {
          // connect drops this handler's promise, so a rejection would never reach it.
          return next(err)
        }
        const route =
          url.pathname === "/auth/google/callback"
            ? "auth/callback"
            : url.pathname.startsWith("/api/")
            ? url.pathname.slice("/api/".length).replace(/\/+$/, "")
            : null
        if (!route || !ROUTE.test(route) || !existsSync(path.join(ROOT, "api", `${route}.ts`))) {
          return next()
        }
        invoke(server, route, req, res).catch((err: unknown) => {
          console.error(`[dev-api] ${url.pathname}:`, err)
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader("Content-Type", "application/json")
            res.end(
              JSON.stringify({ error: err instanceof Error ? err.message : "Internal error" }),
            )
          }
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), devApi()],
})
