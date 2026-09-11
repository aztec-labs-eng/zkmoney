/**
 * Credential gating for every route.
 *
 * The gate binds a request to a per-endpoint, service-namespaced preimage and resolves the TENANT
 * that owns the rows the handler will touch; proving possession is delegated to a verifier. One
 * property is load-bearing: the signed payload is the endpoint's preimage, so a credential minted
 * to read a digest cannot be spent settling an invoice.
 *
 * The tenant is never taken from the path on trust — the gate re-derives the subject from the
 * verified credential and refuses a mismatch, so no caller reaches another business's mailbox.
 */

import { createHash } from "node:crypto"
import type { Request, RequestHandler } from "express"

import type { PgInvoiceStore, Tenant } from "../store/PgInvoiceStore.js"
import { CredentialStoreUnavailable } from "../store/storeUnavailable.js"

/** Matches the store's other 503: long enough to be worth honouring, short enough to retry. */
const STORE_UNAVAILABLE_RETRY_SEC = 5

/**
 * Every request header a verifier reads. The CORS preflight must allow all of them regardless of
 * which verifiers a deployment enables — a browser will not send a header the preflight omits.
 */
export const CREDENTIAL_HEADERS = ["x-obsidion-invoice-signature"] as const

/**
 * A verifier is wired but this tenant has no key on file. The gate answers 503, as it does with no
 * verifier at all: the operator has to act, and the caller's identity was never judged.
 */
export class CredentialNotRegistered extends Error {
  constructor(tenantId: string) {
    super(`no credential registered for tenant ${tenantId}`)
    this.name = "CredentialNotRegistered"
  }
}

export interface TenantCredentialVerifier {
  readonly kind: string
  /** Whether this request carries this credential's material at all (cheap, no I/O). */
  claims(req: Request): boolean
  /**
   * Verify against `clientDataHash` and resolve the tenant id the credential owns. Throws when
   * verification fails; propagates `CredentialStoreUnavailable` from any store it reads.
   */
  verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }>
}

export interface TenantGateDeps {
  /** Skips signature verification only. The tenant is still resolved, so handlers are uniform. */
  testMode: boolean
  /** Accepted credentials, in match order. Empty means none configured → 503. */
  verifiers: TenantCredentialVerifier[]
  tenants: Pick<PgInvoiceStore, "tenantForCredential">
}

/** Set by the gate once a credential verifies. */
export interface TenantContext {
  tenant?: Tenant
  credentialKind?: string
}

/** A `:param` is always one path segment; the express dictionary widens only for wildcards. */
export function pathParam(req: Request, name: string): string {
  const value = req.params[name]
  return Array.isArray(value) ? value.join("/") : value ?? ""
}

export function tenantOf(req: Request): Tenant {
  const { tenant } = req as Request & TenantContext
  if (!tenant) throw new Error("gated request reached the handler with no resolved tenant")
  return tenant
}

/** `preimage` is the per-endpoint challenge the caller must have signed. */
export function requireTenant(
  deps: TenantGateDeps,
  preimage: (req: Request) => string,
): RequestHandler {
  return async (req, res, next) => {
    const declared = pathParam(req, "tenantId").trim()
    if (!declared) {
      res.status(401).json({ error: "missing credentials" })
      return
    }

    let verifierKind: string | undefined
    if (!deps.testMode) {
      if (deps.verifiers.length === 0) {
        res.status(503).json({ error: "no credential verifier configured" })
        return
      }
      const verifier = deps.verifiers.find((v) => v.claims(req))
      if (!verifier) {
        res.status(401).json({ error: "missing credentials" })
        return
      }
      try {
        const clientDataHash = createHash("sha256").update(preimage(req)).digest()
        const { subject } = await verifier.verifyAndConsume(req, clientDataHash)
        if (subject !== declared) {
          // The caller asked us for a mailbox its credential does not own.
          res.status(401).json({ error: "credential subject mismatch" })
          return
        }
        verifierKind = verifier.kind
      } catch (err) {
        if (err instanceof CredentialNotRegistered) {
          console.error(`[credential:${verifier.kind}]`, err.message)
          res.status(503).json({ error: "no credential registered for tenant" })
          return
        }
        // A store the gate had to read is down, not a credential that failed. Answering 401 would
        // tell the caller its identity is invalid and merge two rates no operator can then act on.
        if (err instanceof CredentialStoreUnavailable) {
          console.error(`[credential:${verifier.kind}] store unavailable:`, err)
          res.setHeader("Retry-After", String(STORE_UNAVAILABLE_RETRY_SEC))
          res.status(503).json({ error: "credential store unavailable" })
          return
        }
        console.error(`[credential:${verifier.kind}] verification failed:`, err)
        res.status(401).json({ error: "credential verification failed" })
        return
      }
    }

    let tenant: Tenant | null
    try {
      tenant = await deps.tenants.tenantForCredential(declared)
    } catch (err) {
      console.error("[credential] tenant lookup unavailable:", err)
      res.setHeader("Retry-After", String(STORE_UNAVAILABLE_RETRY_SEC))
      res.status(503).json({ error: "credential store unavailable" })
      return
    }
    if (!tenant) {
      res.status(404).json({ error: "unknown tenant" })
      return
    }
    if (tenant.disabled) {
      res.status(403).json({ error: "tenant disabled" })
      return
    }

    const ctx = req as Request & TenantContext
    ctx.tenant = tenant
    ctx.credentialKind = verifierKind
    next()
  }
}
