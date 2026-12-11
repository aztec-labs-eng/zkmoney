import { bytesToBase64Url } from "@obsidion/passkey-web"

/** The bytes a phone key signs over, as the app builds them in place of a passkey's. */
export interface PhoneKeyAnswer {
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

/**
 * The answer the app's phone key gives for `challenge` on the build's domain `rpId`: authenticator
 * data with user presence and user verification set and no counter, and client data that names
 * only the type, the challenge and the domain's origin. The app's `PhoneKeyAnswer` builds the same
 * bytes, and every account verifier accepts them (`test/phoneKey.test.ts`, and the Noir and
 * Solidity verifiers through `pnpm test:phone-key-parity`).
 */
export async function phoneKeyAnswer(challenge: Uint8Array, rpId: string): Promise<PhoneKeyAnswer> {
  const encode = (text: string) => new TextEncoder().encode(text)
  const authenticatorData = new Uint8Array(37)
  authenticatorData.set(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(rpId))))
  authenticatorData[32] = 0x05
  const clientDataJSON = encode(
    `{"type":"webauthn.get","challenge":"${bytesToBase64Url(
      challenge,
    )}","origin":"https://${rpId}"}`,
  )
  return { authenticatorData, clientDataJSON }
}
