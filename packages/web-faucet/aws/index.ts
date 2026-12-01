import { readFileSync, statSync } from "node:fs"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadSecretsIntoEnv } from "@obsidion/service-runtime/secrets"
import type { VercelRequest, VercelResponse } from "@vercel/node"
import config from "../api/config.js"
import resolve from "../api/resolve.js"
import drip from "../api/drip.js"
import quota from "../api/quota.js"
import login from "../api/auth/login.js"
import callback from "../api/auth/callback.js"
import me from "../api/auth/me.js"
import logout from "../api/auth/logout.js"
import { BASIC_AUTH_CHALLENGE, gateBasicAuth } from "../api/_lib/basicAuth.js"

type Event = {
  version: string
  rawPath: string
  rawQueryString: string
  headers: Record<string, string | undefined>
  cookies?: string[]
  body?: string
  isBase64Encoded?: boolean
  requestContext: {
    requestId: string
    domainName: string
    http: { method: string; sourceIp: string }
  }
}

const routes: Record<string, typeof config> = {
  "/api/config": config,
  "/api/resolve": resolve,
  "/api/drip": drip,
  "/api/quota": quota,
  "/api/auth/login": login,
  "/api/auth/callback": callback,
  "/auth/google/callback": callback,
  "/api/auth/me": me,
  "/api/auth/logout": logout,
}
const publicRoot = fileURLToPath(new URL("../../public/", import.meta.url))
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
}
let ready: Promise<void> | undefined

function readQuery(raw: string): VercelRequest["query"] {
  const query: VercelRequest["query"] = Object.create(null)
  for (const [key, value] of new URLSearchParams(raw)) {
    const prior = query[key]
    if (Array.isArray(prior)) prior.push(value)
    else query[key] = prior === undefined ? value : [prior, value]
  }
  return query
}

function readJson(event: Event): unknown {
  if (!event.body || !event.headers["content-type"]?.startsWith("application/json")) return
  const body = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

export async function handler(event: Event) {
  const { rawPath } = event
  const { domainName, http, requestId } = event.requestContext
  const { method, sourceIp } = http
  const response = {
    statusCode: 200,
    headers: {
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    } as Record<string, string>,
    cookies: [] as string[],
    body: "",
    isBase64Encoded: false,
  }
  const res = {
    setHeader(name: string, value: string | string[] | number) {
      const key = name.toLowerCase()
      if (key === "set-cookie")
        response.cookies.push(...(Array.isArray(value) ? value : [String(value)]))
      else response.headers[key] = String(value)
      return res
    },
    status(statusCode: number, body = "") {
      response.statusCode = statusCode
      response.body = body
      return res
    },
    json(value: unknown) {
      response.body = JSON.stringify(value)
      return res.setHeader("content-type", "application/json")
    },
    redirect(statusCode: number, location: string) {
      return res.status(statusCode).setHeader("location", location)
    },
  }

  let operation = "validate_event"
  const dispatch = async () => {
    if (event.version !== "2.0") throw new Error("Unsupported event")
    operation = "load_secrets"
    process.env.OBSIDION_SECRETS_SOURCE = "aws"
    ready ??= loadSecretsIntoEnv({ environment: "prod", service: "web-faucet" })
    await ready
    process.env.FAUCET_RUNTIME = "aws"
    process.env.FAUCET_DEBUG = "0"
    operation = "validate_origin"
    if (process.env.PUBLIC_BASE_URL?.replace(/\/+$/, "") !== `https://${domainName}`) {
      throw new Error("Invalid origin")
    }
    operation = "handle_request"
    const headers: VercelRequest["headers"] = {
      "authorization": event.headers.authorization,
      "content-type": event.headers["content-type"],
      "cookie": event.cookies?.join("; ") ?? event.headers.cookie,
      "host": domainName,
      "x-forwarded-for": sourceIp,
      "x-forwarded-proto": "https",
    }
    const gate = await gateBasicAuth(headers)
    if (gate.verdict === "challenge") {
      return res
        .status(401, "Authentication required")
        .setHeader("www-authenticate", BASIC_AUTH_CHALLENGE)
    }
    if (gate.setCookie) response.cookies.push(gate.setCookie)

    if (
      rawPath === "/api/drip" &&
      method === "POST" &&
      process.env.FAUCET_DRIPS_ENABLED !== "true"
    ) {
      return res.status(503).json({ error: "Drips disabled" })
    }
    const route = routes[rawPath]
    if (route) {
      const req = { method, headers, query: readQuery(event.rawQueryString), body: readJson(event) }
      return route(req as VercelRequest, res as unknown as VercelResponse)
    }
    if (rawPath.startsWith("/api/")) return res.status(404, "Not found")
    if (method !== "GET" && method !== "HEAD") return res.status(405)
    operation = "serve_asset"
    const path = join(publicRoot, rawPath === "/" ? "index.html" : rawPath)
    if (!path.startsWith(publicRoot) || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
      return res.status(404, "Not found")
    }
    res.setHeader("content-type", mime[extname(path)] ?? "application/octet-stream")
    if (method === "GET") {
      response.body = readFileSync(path, "base64")
      response.isBase64Encoded = true
    }
  }

  try {
    await dispatch()
  } catch {
    console.error("[faucet:aws] request failed", { requestId, operation })
    ready = undefined
    res.status(500).json({ error: "Internal error" })
  }
  console.info("[faucet:aws]", { requestId, statusCode: response.statusCode })
  return response
}
