/**
 * X sign-in: mints the session credential the browser gate consumes.
 *
 *   start()          — generate PKCE + state, stash the verifier server-side, return the authorize URL.
 *   createSession()  — redeem the code, identify the X account, enforce the account-age floor,
 *                      bind the client's P-256 public key.
 *
 * The client generates a NON-EXTRACTABLE key pair and sends only the public JWK, so the credential
 * cannot be exfiltrated from the browser even by script running on the origin. The service never
 * issues a bearer token: a bearer would authenticate the caller but say nothing about WHICH
 * operation is authorized, which is precisely the property the per-endpoint preimage buys.
 */

import { createHash, randomBytes } from "crypto"

import { HttpError } from "../../httpError.js"
import { subjectForXUser } from "../../gating/xSessionCredential.js"
import { boundNameDigest, composeWireNameHash } from "../domain/wireNameHash.js"
import type { IdentityHasher } from "../../stores/identityHash.js"
import type { PgXSessionStore } from "../../stores/PgXSessionStore.js"
import type { XApi, XIdentity } from "./x_api.js"

const X_AUTHORIZE_URL = "https://x.com/i/oauth2/authorize"
/** `users.read` alone; `tweet.read` is required alongside it for the token to be issued at all. */
const SCOPES = ["users.read", "tweet.read"]

export interface XAuthServiceConfig {
  clientId: string
  redirectUri: string
  /** Session lifetime. Sized to outlive one onboarding burst INCLUDING a retry, not to persist. */
  sessionTtlSeconds: number
  /** How long an unredeemed authorize round trip stays valid. */
  handshakeTtlSeconds: number
  /** Minimum X account age to mint a session — what makes the Sybil anchor cost something. 0 disables. */
  minAccountAgeDays: number
}

/** P-256 public JWK, as the browser's `exportKey("jwk")` produces it. */
export interface PublicKeyJwk {
  kty: string
  crv: string
  x: string
  y: string
}

function assertP256Jwk(jwk: PublicKeyJwk): void {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") throw new HttpError(400, "session key must be EC P-256")
  if (!jwk.x || !jwk.y) throw new HttpError(400, "session key is missing coordinates")
  // A private component must never reach us; refuse rather than silently store it.
  if ("d" in jwk) throw new HttpError(400, "session key must be a public key")
}

export class XAuthService {
  constructor(
    private readonly api: XApi,
    private readonly sessions: PgXSessionStore,
    private readonly config: XAuthServiceConfig,
    /** Turns the verified handle into the stored name binding at mint time; the DB never sees the handle. */
    private readonly binding: { hasher: IdentityHasher; ensDomain: string },
  ) {}

  get redirectUri(): string {
    return this.config.redirectUri
  }

  async start(): Promise<{ authorizeUrl: string; state: string; expiresInSeconds: number }> {
    const state = randomBytes(32).toString("base64url")
    const codeVerifier = randomBytes(64).toString("base64url")
    const challenge = createHash("sha256").update(codeVerifier).digest("base64url")

    const expiresAt = Math.floor(Date.now() / 1000) + this.config.handshakeTtlSeconds
    await this.sessions.putHandshake(state, codeVerifier, expiresAt)

    const url = new URL(X_AUTHORIZE_URL)
    url.searchParams.set("response_type", "code")
    url.searchParams.set("client_id", this.config.clientId)
    url.searchParams.set("redirect_uri", this.config.redirectUri)
    url.searchParams.set("scope", SCOPES.join(" "))
    url.searchParams.set("state", state)
    url.searchParams.set("code_challenge", challenge)
    url.searchParams.set("code_challenge_method", "S256")

    return {
      authorizeUrl: url.toString(),
      state,
      expiresInSeconds: this.config.handshakeTtlSeconds,
    }
  }

  async createSession(p: { code: string; state: string; publicKey: PublicKeyJwk }): Promise<{
    sessionId: string
    subject: string
    handle: string
    expiresInSeconds: number
  }> {
    assertP256Jwk(p.publicKey)

    // One-shot: the read deletes, so a replayed (code, state) pair finds nothing.
    const codeVerifier = await this.sessions.takeHandshake(p.state)
    if (!codeVerifier) throw new HttpError(400, "unknown or expired sign-in state")

    let identity: XIdentity
    try {
      const { accessToken } = await this.api.exchangeCode(p.code, codeVerifier)
      identity = await this.api.identify(accessToken)
    } catch (err) {
      console.error("[xauth] code exchange failed:", err)
      throw new HttpError(401, "X sign-in failed")
    }
    const subject = subjectForXUser(identity.id)
    // Lowercased once here; every consumer (the /domain/sign binding, the client's tag) reads
    // the canonical form. X handles are [A-Za-z0-9_], so lowercasing is the whole normalization.
    const handle = identity.handle.toLowerCase()

    // Age floor on the Sybil anchor: fresh X accounts are free to mint, aged ones are not. The age
    // is compared in memory and never stored. No created_at fails CLOSED — an unverifiable age must
    // not pass the gate — but under its own reason so an X API change is diagnosable server-side.
    const minAgeMs = this.config.minAccountAgeDays * 86_400_000
    if (minAgeMs > 0) {
      if (identity.createdAtMs === undefined) {
        console.error("[xauth] /users/me carried no usable created_at; refusing sign-in")
        throw new HttpError(403, "could not verify the age of this X account", {
          details: { reason: "x_account_age_unknown" },
        })
      }
      if (Date.now() - identity.createdAtMs < minAgeMs) {
        throw new HttpError(
          403,
          `this X account is too new to sign up — accounts must be at least ${this.config.minAccountAgeDays} days old`,
          { details: { reason: "x_account_too_young" } },
        )
      }
    }

    const sessionId = randomBytes(32).toString("base64url")
    const expiresAt = Math.floor(Date.now() / 1000) + this.config.sessionTtlSeconds
    // ensDomain is boot-fixed, so the binding check reduces to digest equality at /domain/sign.
    // The plaintext handle goes only to the client (below), from this in-memory value.
    await this.sessions.createSession({
      sessionId,
      subject,
      boundName: boundNameDigest(
        this.binding.hasher,
        composeWireNameHash(handle, this.binding.ensDomain),
      ),
      publicKey: p.publicKey as JsonWebKey,
      expiresAtSeconds: expiresAt,
    })

    return { sessionId, subject, handle, expiresInSeconds: this.config.sessionTtlSeconds }
  }
}
