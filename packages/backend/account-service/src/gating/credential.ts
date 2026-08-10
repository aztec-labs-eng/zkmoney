/**
 * Credential gating for every mutating endpoint. The gate itself only binds a request to a
 * per-endpoint, service-namespaced preimage and resolves the SUBJECT that keys the sponsorship
 * ledger and the signup quota; proving possession is delegated to a `CredentialVerifier`, so a
 * deployment can accept App Attest (iOS), an X session (browsers, which have no App Attest), or
 * both. The security shape is identical either way, and both properties are load-bearing:
 *
 *   1. The signed payload is the endpoint's preimage, so a credential minted for one operation
 *      cannot be spent on another.
 *   2. A replay counter is consumed ATOMICALLY, inside the verifier, BEFORE the handler signs
 *      (the TOCTOU hardening over a read-then-write).
 *
 * The subject is never taken from the request body on trust: the gate re-derives it from the
 * verified credential and rejects a mismatch, so a caller cannot spend another subject's quota.
 */

import { createHash } from "crypto"
import type { Request, RequestHandler } from "express"

import { ASSERTION_HEADER } from "./appAttestCredential.js"
import {
  SESSION_COUNTER_HEADER,
  SESSION_HEADER,
  SESSION_SIGNATURE_HEADER,
} from "./xSessionCredential.js"
import { CredentialStoreUnavailable } from "../stores/storeUnavailable.js"

export type CredentialKind = "app-attest" | "x-session"

/** Matches the quota ledger's, the service's only other 503 for an unreachable store. */
const STORE_UNAVAILABLE_RETRY_SEC = 5

/**
 * Every request header a verifier reads. The CORS preflight must allow all of them regardless of
 * which verifiers a deployment enables — the browser refuses to send a header the preflight omits,
 * so the gate would never see the credential. The CloudFront origin-request policy in
 * `iac/deployment` (via modules/backend-tier) whitelists the same set for the same reason.
 */
export const CREDENTIAL_HEADERS = [
  ASSERTION_HEADER,
  SESSION_HEADER,
  SESSION_SIGNATURE_HEADER,
  SESSION_COUNTER_HEADER,
] as const

export interface CredentialVerifier {
  readonly kind: CredentialKind
  /** Whether this request carries this credential's material at all (cheap, no I/O). */
  claims(req: Request): boolean
  /**
   * Verify the credential against `clientDataHash` and consume its replay counter atomically.
   * Resolves the subject keying the ledger + quota, and — when the credential vouches for a
   * specific identity — that identity's bound-name digest, the only name /domain/sign will sign
   * for it. Throws when verification or counter consumption fails, and propagates
   * `CredentialStoreUnavailable` from the stores it reads.
   */
  verifyAndConsume(
    req: Request,
    clientDataHash: Buffer,
  ): Promise<{ subject: string; boundName?: Buffer }>
}

export interface CredentialGateOptions {
  testMode: boolean
  /** Accepted credentials, in match order. Empty means "no credential configured" → 503. */
  verifiers: CredentialVerifier[]
  /** Per-endpoint, service-namespaced challenge preimage. */
  preimage: (req: Request) => string
  /** The subject the CALLER claims, checked against the verified one (default: req.body.keyId). */
  subjectFrom?: (req: Request) => string | undefined
}

/** Set by the gate once a credential verifies, for handlers that need provenance. */
export interface CredentialContext {
  credentialKind?: CredentialKind
  credentialSubject?: string
  /** The credential's bound-name digest, when it vouches for one — the only name /domain/sign will sign for it. */
  credentialBoundName?: Buffer
}

export function requireCredential(opts: CredentialGateOptions): RequestHandler {
  return async (req, res, next) => {
    if (opts.testMode) {
      next()
      return
    }
    if (opts.verifiers.length === 0) {
      res.status(503).json({ error: "no credential verifier configured" })
      return
    }

    const verifier = opts.verifiers.find((v) => v.claims(req))
    if (!verifier) {
      res.status(401).json({ error: "missing credentials" })
      return
    }

    const declared = (opts.subjectFrom?.(req) ?? (req.body?.keyId as string | undefined))?.trim()
    if (!declared) {
      res.status(401).json({ error: "missing credentials" })
      return
    }

    try {
      const clientDataHash = createHash("sha256").update(opts.preimage(req)).digest()
      const { subject, boundName } = await verifier.verifyAndConsume(req, clientDataHash)
      if (subject !== declared) {
        // The caller asked us to spend a subject its credential does not own.
        res.status(401).json({ error: "credential subject mismatch" })
        return
      }
      const ctx = req as Request & CredentialContext
      ctx.credentialKind = verifier.kind
      ctx.credentialSubject = subject
      ctx.credentialBoundName = boundName
      next()
    } catch (err) {
      // A store the gate had to read is down, not a credential that failed. Reporting that as 401
      // would tell the caller its identity is invalid, and would leave the two rates — outage and
      // forgery — as one number no operator can act on.
      if (err instanceof CredentialStoreUnavailable) {
        console.error(`[credential:${verifier.kind}] store unavailable:`, err)
        res.setHeader("Retry-After", String(STORE_UNAVAILABLE_RETRY_SEC))
        res.status(503).json({ error: "credential store unavailable" })
        return
      }
      console.error(`[credential:${verifier.kind}] verification failed:`, err)
      res.status(401).json({ error: "credential verification failed" })
    }
  }
}
