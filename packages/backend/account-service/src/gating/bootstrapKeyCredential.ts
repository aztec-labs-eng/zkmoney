/**
 * Bootstrap-key request auth — the sole `/domain/sign` gate, replacing the deleted App-Attest and
 * X-session credentials (registration-fee.md: both are removed). The wallet's own bootstrap key
 * signs the request preimage directly; there is no session mint or device-registration step, since
 * the client already holds this key from wallet creation.
 *
 * The signature is a raw ECDSA (secp256k1) signature over `clientDataHash` (the same 32-byte
 * SHA-256 digest every credential kind verifies against), so the subject is recovered directly —
 * no stored public key, no separate keyId assertion. Unlike App Attest / X-session, this is a
 * software key with no hardware signCount to anchor a replay counter to, but the preimage already
 * binds the signature to one exact (nameHash, userAddress) pair (see DOMAIN_SIGN_PREIMAGE), so a
 * captured signature cannot be repointed at a different request.
 *
 * This is a REQUEST-AUTH signature only, distinct from the on-chain `consentSig` the Registry's
 * `register()` verifies over the registration record (registration-fee.md §SIPA).
 */

import { recoverAddress } from "viem"
import type { Hex } from "viem"
import type { Request } from "express"

import type { CredentialKind, CredentialVerifier } from "./credential.js"

export const BOOTSTRAP_SIGNATURE_HEADER = "x-obsidion-bootstrap-signature"

export class BootstrapKeyCredential implements CredentialVerifier {
  readonly kind: CredentialKind = "bootstrap-key"

  claims(req: Request): boolean {
    return Boolean(req.header(BOOTSTRAP_SIGNATURE_HEADER))
  }

  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const signature = req.header(BOOTSTRAP_SIGNATURE_HEADER)?.trim()
    if (!signature) throw new Error("missing bootstrap-key credentials")

    const address = await recoverAddress({
      hash: `0x${clientDataHash.toString("hex")}` as Hex,
      signature: signature as Hex,
    })
    return { subject: address.toLowerCase() }
  }
}
