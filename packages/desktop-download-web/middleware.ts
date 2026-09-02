export const config = { matcher: ["/docs/guides(.*)"], runtime: "nodejs" }

const GATED_PATH = "/docs/guides"
const CHALLENGE = 'Basic realm="zk.money docs", charset="UTF-8"'
const BASIC_HEADER = /^Basic +([A-Za-z0-9+/]+=*)$/i

type Env = Record<string, string | undefined>
type Credentials = { user: string; pass: string }

export async function gate(request: Request, env: Env): Promise<Response | undefined> {
  const path = new URL(request.url).pathname.replace(/\/+$/, "")
  if (path !== GATED_PATH) return undefined
  const user = env.BASIC_AUTH_USER
  const pass = env.BASIC_AUTH_PASS
  if (!user || !pass) return unauthorized()
  const supplied = credentials(request.headers.get("authorization"))
  if (!supplied) return unauthorized()
  const userOk = await equal(supplied.user, user)
  const passOk = await equal(supplied.pass, pass)
  return userOk && passOk ? undefined : unauthorized()
}

export default function middleware(request: Request): Promise<Response | undefined> {
  return gate(request, process.env)
}

function credentials(header: string | null): Credentials | undefined {
  const token = header?.match(BASIC_HEADER)?.[1]
  if (!token) return undefined
  let decoded: string
  try {
    const bytes = Uint8Array.from(atob(token), (char) => char.charCodeAt(0))
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
  const separator = decoded.indexOf(":")
  if (separator === -1) return undefined
  return { user: decoded.slice(0, separator), pass: decoded.slice(separator + 1) }
}

async function equal(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([digest(a), digest(b)])
  let diff = 0
  for (let i = 0; i < digestA.length; i++) diff |= digestA[i] ^ digestB[i]
  return diff === 0
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
}

function unauthorized(): Response {
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": CHALLENGE, "Cache-Control": "no-store" },
  })
}
