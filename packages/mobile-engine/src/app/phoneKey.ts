import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { base64UrlToBytes, bytesToBase64Url, bytesToHex, hexToBytes } from "@obsidion/passkey-web"
import { makeSignupBackup } from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import type { PhoneKeyHost } from "../platform/host"
import type { SecondKey } from "../platform/secondKey"
import type { MadePhoneKey } from "../protocol"
import type { MobilePage } from "./session"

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

/**
 * A made phone key as a backup passkey's creation: its secret stands in for the PRF output, under
 * the first slot, with an empty user handle. It is bound to this phone, so it backs up nowhere.
 */
export function phoneKeyCreation(made: MadePhoneKey): BackupKeyCreation {
  return {
    created: {
      credentialId: made.credentialId,
      pubkey: hexToBytes(made.pubkey),
      transports: undefined,
      userHandle: new Uint8Array(),
      backupEligible: false,
    },
    slot: "first",
    prfOutput: hexToBytes(made.secret),
    securityKey: false,
  }
}

/**
 * Seals `secretKey` to a made phone key through the web's sign-up backup, as a backup passkey's
 * envelope, for the account's L1 owner.
 */
export async function sealPhoneKey(
  page: MobilePage,
  secretKey: Fr,
  made: MadePhoneKey,
  signal: AbortSignal,
): Promise<SecondKey> {
  const { backup } = await makeSignupBackup({
    session: { page },
    secretKey,
    signal,
    create: (seal) => seal(phoneKeyCreation(made)),
    credentialIdBytes: base64UrlToBytes,
  })
  return {
    pubkeyHex: backup.pubkeyHex,
    credentialId: `0x${bytesToHex(base64UrlToBytes(backup.credentialId))}`,
    envelope: `0x${backup.envelopeHex}`,
    ...(backup.pointer && { pointer: backup.pointer }),
  }
}

/**
 * The key of the phone key this phone holds, whether or not it can sign: a new account this phone
 * made may list it beside its passkey.
 */
export async function phoneKeyOf(host: PhoneKeyHost | undefined): Promise<string | undefined> {
  return host && (await bestEffort("unknown", host.state()))?.pubkey
}
