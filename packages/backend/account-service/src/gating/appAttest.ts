/**
 * App-Attest gating (plan §4.1). Every mutating endpoint is gated behind an
 * assertion bound to that exact operation via a service-namespaced preimage,
 * and the device's monotonic counter is advanced by an atomic compare-and-swap
 * BEFORE the handler signs (the TOCTOU hardening over ens-gateway's verbatim
 * read-then-write).
 *
 * Under IS_TEST_MODE the gate is a pass-through — this is the locally-testable
 * slice (plan D4). The production assertion verifier is a port of
 * ens-gateway's AppAttestVerifier (cert chain / OID / assertion), gated on Q4
 * (share store vs scope per service); injected here as `verifier`.
 */

import { createHash } from "crypto"
import type { Request, RequestHandler } from "express"

export interface AppAttestAssertionVerifier {
  /**
   * Verify an Apple App Attest assertion for `keyId` over `clientDataHash`.
   * Resolves with the assertion's signCount on success; throws on any failure.
   */
  verifyAssertion(
    keyId: string,
    assertion: string,
    clientDataHash: Buffer,
  ): Promise<{ signCount: number }>
}

export interface CounterStore {
  /** Atomic CAS; false means the assertion is a replay (or no such key). */
  advanceCounter(keyId: string, counter: number): Promise<boolean>
}

export interface AppAttestGateOptions {
  testMode: boolean
  verifier: AppAttestAssertionVerifier | null
  counterStore: CounterStore
  /** Per-endpoint, service-namespaced challenge preimage (plan §4.1 table). */
  preimage: (req: Request) => string
  /** Where the device keyId comes from (default: req.body.keyId). */
  keyIdFrom?: (req: Request) => string | undefined
}

export function requireAppAttest(opts: AppAttestGateOptions): RequestHandler {
  return async (req, res, next) => {
    if (opts.testMode) {
      next()
      return
    }
    if (!opts.verifier) {
      res.status(503).json({ error: "app-attest verifier not configured" })
      return
    }

    const keyId = (opts.keyIdFrom?.(req) ?? (req.body?.keyId as string | undefined))?.trim()
    const assertion = req.header("x-app-attest-assertion")
    if (!keyId || !assertion) {
      res.status(401).json({ error: "missing app-attest credentials" })
      return
    }

    try {
      const clientDataHash = createHash("sha256").update(opts.preimage(req)).digest()
      const { signCount } = await opts.verifier.verifyAssertion(keyId, assertion, clientDataHash)
      // CAS the counter BEFORE the handler signs (plan §4.1).
      const advanced = await opts.counterStore.advanceCounter(keyId, signCount)
      if (!advanced) {
        res.status(401).json({ error: "assertion replay" })
        return
      }
      next()
    } catch (err) {
      console.error("[appAttest] assertion verification failed:", err)
      res.status(401).json({ error: "app-attest verification failed" })
    }
  }
}
