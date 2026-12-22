import { createHash } from "node:crypto"
import { PAY_PAGE_PATH } from "./socialPreview"
import { STARTUP_IMAGE_PATH } from "./startupImages"

export type BasicAuthVerdict = "off" | "ok" | "challenge"

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  if (ea.length !== eb.length) return false
  let diff = 0
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i]
  return diff === 0
}

export function checkBasicAuth(
  authorizationHeader: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): BasicAuthVerdict {
  const user = env.BASIC_AUTH_USER || ""
  if (!user) return "off"
  const pass = env.BASIC_AUTH_PASS || ""

  if (authorizationHeader?.startsWith("Basic ")) {
    try {
      const decoded = atob(authorizationHeader.slice(6))
      const sep = decoded.indexOf(":")
      if (
        sep !== -1 &&
        safeEqual(decoded.slice(0, sep), user) &&
        safeEqual(decoded.slice(sep + 1), pass)
      ) {
        return "ok"
      }
    } catch {}
  }
  return "challenge"
}

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money wallet"'

const LINK_PREVIEW_PATHS = new Set(["/og.png", "/favicon.png", "/link", "/request", "/split"])

const HOME_SCREEN_PATHS = new Set([
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
])

export function isPublicPath(method: string | undefined, path: string): boolean {
  return (
    (method === "GET" || method === "HEAD") &&
    (LINK_PREVIEW_PATHS.has(path) ||
      PAY_PAGE_PATH.test(path) ||
      HOME_SCREEN_PATHS.has(path) ||
      STARTUP_IMAGE_PATH.test(path))
  )
}

export const BASIC_AUTH_COOKIE = "__Host-basic-auth"
const REMEMBER_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000"

function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=")
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

export function gateBasicAuth(
  headers: { authorization?: string; cookie?: string },
  env: Record<string, string | undefined> = process.env,
): { verdict: BasicAuthVerdict; setCookie?: string } {
  const user = env.BASIC_AUTH_USER || ""
  if (!user) return { verdict: "off" }
  const token = createHash("sha256")
    .update(`${BASIC_AUTH_COOKIE}:${user}:${env.BASIC_AUTH_PASS || ""}`)
    .digest("hex")
  const remembered = cookieValue(headers.cookie, BASIC_AUTH_COOKIE)
  if (remembered !== undefined && safeEqual(remembered, token)) return { verdict: "ok" }
  if (checkBasicAuth(headers.authorization, env) !== "ok") return { verdict: "challenge" }
  return { verdict: "ok", setCookie: `${BASIC_AUTH_COOKIE}=${token}; ${REMEMBER_ATTRIBUTES}` }
}
