import { p256 } from "@noble/curves/p256"
import type { PasskeyAssertResult } from "./passkeyCeremony.js"
import { signedDigest } from "./pubkeyRecovery.js"

/** A passkey's signature in the form an account contract verifies. */
export interface CompactAssertion {
  /** 64-byte low-S r‖s. */
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

/** `assertion` with its DER signature as the low-S r‖s an account contract verifies. */
export function compactAssertion(
  assertion: Pick<PasskeyAssertResult, "signatureDer" | "authenticatorData" | "clientDataJSON">,
): CompactAssertion {
  return {
    signature: p256.Signature.fromDER(assertion.signatureDer).normalizeS().toCompactRawBytes(),
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
  }
}

/** Whether `signed` is `pubkey`'s (64-byte x‖y) signature over its own WebAuthn message. */
export async function signatureMatchesKey(
  signed: CompactAssertion,
  pubkey: Uint8Array,
): Promise<boolean> {
  const point = new Uint8Array(65)
  point[0] = 0x04
  point.set(pubkey, 1)
  return p256.verify(signed.signature, await signedDigest(signed), point, { format: "compact" })
}
