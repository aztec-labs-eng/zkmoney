import { createHash } from "crypto"
import type { Request, RequestHandler } from "express"

import { safeErrorDetail } from "@obsidion/service-runtime/logging"

import { BOOTSTRAP_SIGNATURE_HEADER } from "./bootstrapKeyCredential.js"
import { CredentialStoreUnavailable } from "../stores/storeUnavailable.js"

export type CredentialKind = "bootstrap-key"

const STORE_UNAVAILABLE_RETRY_SEC = 5

export const CREDENTIAL_HEADERS = [BOOTSTRAP_SIGNATURE_HEADER] as const

export interface CredentialVerifier {
  readonly kind: CredentialKind
  claims(req: Request): boolean
  verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }>
}

export interface CredentialGateOptions {
  testMode: boolean
  verifiers: CredentialVerifier[]
  preimage: (req: Request) => string
  subjectFrom?: (req: Request) => string | undefined
}

export interface CredentialContext {
  credentialKind?: CredentialKind
  credentialSubject?: string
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
      const { subject } = await verifier.verifyAndConsume(req, clientDataHash)
      if (subject !== declared) {
        res.status(401).json({ error: "credential subject mismatch" })
        return
      }
      const ctx = req as Request & CredentialContext
      ctx.credentialKind = verifier.kind
      ctx.credentialSubject = subject
      next()
    } catch (err) {
      if (err instanceof CredentialStoreUnavailable) {
        console.error(`[credential:${verifier.kind}] store unavailable:`, safeErrorDetail(err))
        res.setHeader("Retry-After", String(STORE_UNAVAILABLE_RETRY_SEC))
        res.status(503).json({ error: "credential store unavailable" })
        return
      }
      console.error(`[credential:${verifier.kind}] verification failed:`, safeErrorDetail(err))
      res.status(401).json({ error: "credential verification failed" })
    }
  }
}
