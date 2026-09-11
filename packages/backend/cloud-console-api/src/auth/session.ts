import { randomBytes } from "node:crypto"
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose"
import type { CookieOptions, Request, Response } from "express"
import type { CloudConsoleSession } from "@obsidion/core/types"
import { ConsoleError } from "../sources/types.js"

export const SESSION_COOKIE = "__Host-cloud-console-session"
export const TRANSACTION_COOKIE = "__Host-cloud-console-transaction"
export const DOMAIN = "aztec-labs.com"
const cookieOptions: CookieOptions = { secure: true, httpOnly: true, sameSite: "lax", path: "/" }
export type SessionKey = { id: string; key: Uint8Array }
export interface Identity {
  sub: string
  hd: string
  email_verified: true
  exp: number
}
export interface Transaction {
  state: string
  nonce: string
  verifier: string
  returnTo: string
  exp: number
}

export function readCookie(req: Request, name: string): string | undefined {
  const matches = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + "="))
  return matches.length === 1 ? matches[0].slice(name.length + 1) : undefined
}
export function clearCookie(res: Response, name: string) {
  res.clearCookie(name, cookieOptions)
}
export function localReturnPath(value: unknown): string {
  if (value === undefined) return "/"
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\x00-\x20]/.test(value) ||
    /%(?:2f|5c|0[0-9a-f]|1[0-9a-f])/i.test(value)
  )
    throw new ConsoleError("invalid_query")
  const parsed = new URL(value, "https://console.invalid")
  if (parsed.origin !== "https://console.invalid" || parsed.pathname.toLowerCase().startsWith("/auth/"))
    throw new ConsoleError("invalid_query")
  return parsed.pathname + parsed.search + parsed.hash
}

export class Sessions {
  constructor(private readonly origin: string, private readonly keys: readonly SessionKey[]) {
    if (
      !keys.length ||
      keys.some((key) => key.key.length !== 32 || !/^[\w-]{1,32}$/.test(key.id)) ||
      new Set(keys.map((key) => key.id)).size !== keys.length
    )
      throw new Error("Invalid console session keys")
  }
  private async encrypt(payload: JWTPayload, purpose: string, expires: number): Promise<string> {
    return new EncryptJWT(payload)
      .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: this.keys[0].id, typ: "JWT" })
      .setIssuer(this.origin)
      .setAudience(`${this.origin}/${purpose}`)
      .setIssuedAt()
      .setExpirationTime(expires)
      .encrypt(this.keys[0].key)
  }
  private async decrypt(cookie: string | undefined, purpose: string): Promise<JWTPayload> {
    if (!cookie || cookie.length > 8192) throw new ConsoleError("unauthenticated", 401)
    try {
      const { payload } = await jwtDecrypt(
        cookie,
        (header) => {
          const key = this.keys.find((candidate) => candidate.id === header.kid)
          if (!key) throw new Error("Unknown key")
          return key.key
        },
        {
          issuer: this.origin,
          audience: `${this.origin}/${purpose}`,
          keyManagementAlgorithms: ["dir"],
          contentEncryptionAlgorithms: ["A256GCM"],
          requiredClaims: ["iat", "exp"],
          maxTokenAge: purpose === "session" ? "1h" : "10m",
        },
      )
      return payload
    } catch {
      throw new ConsoleError("unauthenticated", 401)
    }
  }
  async issue(identity: Identity, res: Response): Promise<void> {
    const now = Math.floor(Date.now() / 1000)
    if (
      identity.hd !== DOMAIN ||
      identity.email_verified !== true ||
      !identity.sub ||
      identity.exp <= now
    )
      throw new ConsoleError("forbidden", 403)
    const expires = Math.min(now + 3600, identity.exp)
    const value = await this.encrypt(
      {
        sub: identity.sub,
        hd: identity.hd,
        verified: true,
        idpExp: identity.exp,
        csrf: randomBytes(32).toString("base64url"),
      },
      "session",
      expires,
    )
    res.cookie(SESSION_COOKIE, value, {
      ...cookieOptions,
      maxAge: Math.max(0, expires * 1000 - Date.now()),
    })
  }
  async read(req: Request): Promise<CloudConsoleSession> {
    const payload = await this.decrypt(readCookie(req, SESSION_COOKIE), "session")
    if (
      payload.hd !== DOMAIN ||
      payload.verified !== true ||
      typeof payload.sub !== "string" ||
      !payload.sub ||
      typeof payload.csrf !== "string" ||
      !/^[\w-]{43}$/.test(payload.csrf) ||
      typeof payload.idpExp !== "number" ||
      payload.exp! > payload.idpExp ||
      payload.exp! - payload.iat! > 3600
    )
      throw new ConsoleError("unauthenticated", 401)
    return {
      subject: payload.sub,
      expiresAt: new Date(payload.exp! * 1000).toISOString(),
      csrfToken: payload.csrf,
    }
  }
  async setTransaction(transaction: Transaction, res: Response): Promise<void> {
    res.cookie(
      TRANSACTION_COOKIE,
      await this.encrypt({ ...transaction }, "transaction", transaction.exp),
      { ...cookieOptions, maxAge: Math.max(0, transaction.exp * 1000 - Date.now()) },
    )
  }
  async transaction(req: Request): Promise<Transaction> {
    const payload = await this.decrypt(readCookie(req, TRANSACTION_COOKIE), "transaction")
    if (
      ![payload.state, payload.nonce, payload.verifier].every(
        (value) => typeof value === "string" && /^[\w-]{43,128}$/.test(value),
      )
    )
      throw new ConsoleError("unauthenticated", 401)
    return {
      state: payload.state as string,
      nonce: payload.nonce as string,
      verifier: payload.verifier as string,
      returnTo: localReturnPath(payload.returnTo),
      exp: payload.exp!,
    }
  }
}
