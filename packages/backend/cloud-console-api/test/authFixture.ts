import { createHash } from "node:crypto"
import { generateKeyPair, exportJWK, SignJWT, type JWTPayload } from "jose"
import * as oidc from "openid-client"
import { googleConfiguration, GoogleLogin } from "../src/auth/google.js"
import type { TransactionStore } from "../src/auth/transactions.js"

export const fixtureOrigin = "https://console.test"
export async function googleFixture(origin = fixtureOrigin) {
  const pair = await generateKeyPair("RS256")
  const attacker = await generateKeyPair("RS256")
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "fixture", alg: "RS256", use: "sig" }
  const config = googleConfiguration("console-client", "fixture-secret")
  const codes = new Map<string, { claims: JWTPayload; challenge: string; forged: boolean }>()
  config[oidc.customFetch] = async (input, options) => {
    if (String(input).includes("/certs"))
      return new Response(JSON.stringify({ keys: [jwk] }), {
        headers: { "content-type": "application/json" },
      })
    const params = new URLSearchParams(options?.body as string)
    const pending = codes.get(params.get("code") ?? "")
    codes.delete(params.get("code") ?? "")
    if (
      !pending ||
      createHash("sha256")
        .update(params.get("code_verifier") ?? "")
        .digest("base64url") !== pending.challenge ||
      params.get("redirect_uri") !== origin + "/auth/google/callback"
    )
      return new Response(JSON.stringify({ error: "invalid_grant" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      })
    const token = await new SignJWT(pending.claims)
      .setProtectedHeader({ alg: "RS256", kid: "fixture" })
      .sign(pending.forged ? attacker.privateKey : pair.privateKey)
    return new Response(
      JSON.stringify({ access_token: "discard-me", token_type: "Bearer", id_token: token }),
      { headers: { "content-type": "application/json" } },
    )
  }
  return {
    login: new GoogleLogin(config, origin),
    authorize(url: string, override: JWTPayload = {}, forged = false) {
      const params = new URL(url).searchParams
      const code = String(codes.size) + Math.random()
      const now = Math.floor(Date.now() / 1000)
      codes.set(code, {
        challenge: params.get("code_challenge")!,
        forged,
        claims: {
          iss: "https://accounts.google.com",
          aud: "console-client",
          sub: "google-subject-123",
          email: "staff@aztec-labs.com",
          email_verified: true,
          hd: "aztec-labs.com",
          nonce: params.get("nonce"),
          iat: now,
          exp: now + 3600,
          ...override,
        },
      })
      return `/auth/google/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(
        params.get("state")!,
      )}`
    },
  }
}
export function memoryTransactions(): TransactionStore {
  const used = new Set<string>()
  return {
    async consume(state) {
      if (used.has(state)) return false
      used.add(state)
      return true
    },
  }
}
