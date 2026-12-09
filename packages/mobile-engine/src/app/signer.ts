import { WalletError } from "@obsidion/core/errors"
import {
  bytesToBase64Url,
  compactAssertion,
  hexToBytes,
  signatureMatchesKey,
} from "@obsidion/passkey-web"
import type { SignChallengeOptions, WebAuthnSignResult } from "@obsidion/sdk"
import type { NativeSign } from "../platform/host"
import type { PaymentStage } from "./paymentStage"

/** The challenge a passkey's client data names, or nothing when it is not client data. */
function signedOver(clientDataJSON: Uint8Array): unknown {
  try {
    const text = new TextDecoder().decode(clientDataJSON)
    return (JSON.parse(text) as { challenge?: unknown }).challenge
  } catch {
    return undefined
  }
}

/**
 * The account's signer: the app asks the passkey that signed in to sign a transaction's hash
 * (internal-docs/mobile/README.md, "Signing a payment"). A signature by any other key is refused here,
 * before anything is proven or sent. `hear` learns when the hash goes to the app and when its
 * signature checks out, the payment's passkey step.
 */
export function passkeySigner(
  sign: NativeSign | undefined,
  /** The signed-in passkey's key, 64 bytes x‖y. */
  pubkey: Uint8Array,
  hear: PaymentStage["hear"],
): (challenge: Buffer, opts?: SignChallengeOptions) => Promise<WebAuthnSignResult> {
  return async (challenge) => {
    if (!sign) throw new WalletError("tx.failed", "no app to ask the passkey to sign")
    hear({ kind: "asked" })
    const answer = await sign(challenge).catch((cause: unknown) => {
      // The app's own words for why it did not ask, such as a build with no passkey.
      const why = cause instanceof Error ? cause.message : String(cause)
      throw new WalletError("tx.failed", `the app did not sign: ${why}`, { cause })
    })
    if (!answer) throw new WalletError("aborted", "the passkey sheet was closed")
    const signed = compactAssertion({
      signatureDer: hexToBytes(answer.signature),
      authenticatorData: hexToBytes(answer.authenticatorData),
      clientDataJSON: hexToBytes(answer.clientDataJSON),
    })
    if (!(await signatureMatchesKey(signed, pubkey)))
      throw new WalletError("passkey.unasked", "another passkey than the account's signed")
    // The account reads the hash from the client data, so another one would fail after a proof.
    // Not through `Buffer`: the page's has no base64url, which Node's has.
    if (signedOver(signed.clientDataJSON) !== bytesToBase64Url(challenge))
      throw new WalletError("passkey.unasked", "the passkey signed another hash")
    hear({ kind: "signed" })
    return signed
  }
}
