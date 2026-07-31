// Optional site-wide HTTP basic auth, on when a user is configured (empty counts as unset).
// Shared by the Vercel edge middleware and the vite dev/preview server, so no Node APIs here.
//
// Credentials come from `basicAuthBuildSecrets`, which CI writes from repo secrets before the build.
// `process.env` still wins where it is set, so a Vercel project env var rotates the pair without a
// rebuild, and an exported shell var gates a local `pnpm preview`.
//
// packages/web-faucet carries the same gate for the same reason; the two are independent Vercel
// projects, so the primitive is copied rather than shared through a workspace package.
import { BASIC_AUTH_BUILD_PASS, BASIC_AUTH_BUILD_USER } from "./basicAuthBuildSecrets.js"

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
  const user = env.BASIC_AUTH_USER || BASIC_AUTH_BUILD_USER
  if (!user) return "off"
  const pass = env.BASIC_AUTH_PASS || BASIC_AUTH_BUILD_PASS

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
    } catch {
      // malformed base64
    }
  }
  return "challenge"
}

export const BASIC_AUTH_CHALLENGE = 'Basic realm="zk.money wallet"'
