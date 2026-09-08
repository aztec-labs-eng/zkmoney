import { p256 } from "@noble/curves/p256"
import { provingProgress } from "@obsidion/proving-progress"
import type { WebAuthnSignResult } from "@obsidion/sdk"
import type { PasskeyCeremony } from "./passkeyCeremony"

/**
 * signFn for `WebAuthnAlphaAuthProvider`: assert with the 32-byte messageHash
 * as the WebAuthn challenge and convert the DER signature to the 64-byte
 * low-S r||s the account contract verifies.
 *
 * The assertion also evaluates the PRF (`prfSalt`) and hands the output to
 * `onPrf` — one ceremony both signs AND yields the MSK material. That lets a
 * locked session commit the MSK as a side-effect of its first signature (see
 * `WebAlphaAuthService`), collapsing unlock+sign into a single prompt.
 *
 * The ceremony is bracketed by `signing-start` / `signing-end` (mobile does the same around its
 * native sheet): it is a user-paced system modal, and it is the last beat a send or withdrawal
 * needs the user for. The pay and withdraw modals hand off to the notification bar on `signing-end`
 * and let the proof finish in the background. A cancelled or failed assertion ends the bracket with
 * `failed`, so those modals stay for the error.
 */
export function makeWebauthnSignFn(
  ceremony: PasskeyCeremony,
  rpId: string,
  credentialId: string,
  opts?: {
    prfSalt?: Uint8Array
    onPrf?: (prfFirst: Uint8Array | undefined) => void
  },
): (challenge: Buffer) => Promise<WebAuthnSignResult> {
  return async (challenge: Buffer) => {
    provingProgress.emitSigningStart()
    let assertion
    try {
      assertion = await ceremony.assert({
        rpId,
        challenge: new Uint8Array(challenge),
        credentialIds: [credentialId],
        prfFirstSalt: opts?.prfSalt,
      })
    } catch (e) {
      provingProgress.emitSigningEnd(undefined, true)
      throw e
    }
    provingProgress.emitSigningEnd()
    opts?.onPrf?.(assertion.prfFirst)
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
