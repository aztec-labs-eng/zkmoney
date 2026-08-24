import { p256 } from "@noble/curves/p256"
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
 */
/** Fired after each passkey assertion; progress UIs start their clock here, not at prompt time. */
export const PASSKEY_SIGNED_EVENT = "ww:passkey-signed"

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
    const assertion = await ceremony.assert({
      rpId,
      challenge: new Uint8Array(challenge),
      credentialIds: [credentialId],
      prfFirstSalt: opts?.prfSalt,
    })
    window.dispatchEvent(new Event(PASSKEY_SIGNED_EVENT))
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
