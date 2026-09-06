import { p256 } from "@noble/curves/p256"
import { provingProgress } from "@obsidion/proving-progress"
import type { WebAuthnSignResult } from "@obsidion/sdk"
import type { PasskeyCeremony } from "@obsidion/passkey-web"

/**
 * signFn for `WebAuthnAlphaAuthProvider`: assert with the 32-byte messageHash as the WebAuthn
 * challenge and convert the DER signature to the 64-byte low-S r||s the account contract
 * verifies. The assertion reads no PRF: a signature never unlocks a session, and the route it
 * takes is unconstrained, since the contract verifies the signature against the enrolled key
 * whatever device produced it.
 *
 * The ceremony is bracketed by `signing-start` / `signing-end` (mobile does the same around its
 * native sheet): it is a user-paced system modal, and it is the last beat a send or withdrawal
 * needs the user for. The pay and withdraw modals hand off to the notification bar on `signing-end`
 * and let the proof finish in the background. `finally` fires it even when the user cancels.
 */
export function makeWebauthnSignFn(
  ceremony: PasskeyCeremony,
  rpId: string,
  credentialId: string,
): (challenge: Buffer) => Promise<WebAuthnSignResult> {
  return async (challenge: Buffer) => {
    provingProgress.emitSigningStart()
    let assertion
    try {
      assertion = await ceremony.assert({
        rpId,
        challenge: new Uint8Array(challenge),
        credentialIds: [credentialId],
      })
    } finally {
      provingProgress.emitSigningEnd()
    }
    const signature = p256.Signature.fromDER(assertion.signatureDer)
      .normalizeS()
      .toCompactRawBytes()
    return {
      signature,
      authenticatorData: assertion.authenticatorData,
      clientDataJSON: assertion.clientDataJSON,
    }
  }
}
