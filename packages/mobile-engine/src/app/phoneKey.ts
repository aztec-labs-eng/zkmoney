import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { base64UrlToBytes, bytesToBase64Url, bytesToHex, hexToBytes } from "@obsidion/passkey-web"
import { WebAuthnAlphaAuthProvider, type SignChallengeOptions } from "@obsidion/sdk"
import { makeSignupBackup } from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import { PhoneKeyUnavailable, type NativeSign, type PhoneKeyHost } from "../platform/host"
import type { SecondKey } from "../platform/secondKey"
import type { MadePhoneKey } from "../protocol"
import type { PaymentStage } from "./paymentStage"
import type { MobilePage } from "./session"
import { passkeySigner } from "./signer"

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
 * Seals `secretKey` to a sign-up's second key, a backup passkey or a phone key as one, through the
 * web's sign-up backup, as a backup passkey's envelope, for the account's L1 owner.
 */
export async function sealSecondKey(
  page: MobilePage,
  secretKey: Fr,
  second: BackupKeyCreation,
  signal: AbortSignal,
): Promise<SecondKey> {
  const { backup } = await makeSignupBackup({
    session: { page },
    secretKey,
    signal,
    create: (seal) => seal(second),
    credentialIdBytes: base64UrlToBytes,
  })
  return {
    pubkeyHex: backup.pubkeyHex,
    credentialId: `0x${bytesToHex(base64UrlToBytes(backup.credentialId))}`,
    envelope: `0x${backup.envelopeHex}`,
    ...(backup.pointer && { pointer: backup.pointer }),
  }
}

/** A key that signs for the account: its 64 bytes x‖y hex, and the app's signer for it. */
export interface Signer {
  pubkey: string
  sign: NativeSign | undefined
}

/**
 * The phone key this phone holds, while it can sign: not after Face ID or the fingerprints changed.
 * A phone that can't say signs with the passkey.
 */
export async function readyPhoneKey(host: PhoneKeyHost | undefined): Promise<Signer | undefined> {
  const read = host && (await bestEffort("unknown", host.state()))
  return host && read?.state === "ready" && read.pubkey
    ? { pubkey: read.pubkey, sign: host.sign }
    : undefined
}

/**
 * The key of the phone key this phone holds, whether or not it can sign: a new account this phone
 * made may list it beside its passkey.
 */
export async function phoneKeyOf(host: PhoneKeyHost | undefined): Promise<string | undefined> {
  return host && (await bestEffort("unknown", host.state()))?.pubkey
}

/** What signs for the account of `passkeys`: the phone key when the account lists it, else `passkey`. */
export function signerFor(
  passkeys: readonly string[],
  phone: Signer | undefined,
  passkey: Signer,
): Signer {
  const listed = phone && passkeys.some((key) => key.toLowerCase() === phone.pubkey.toLowerCase())
  return listed ? phone : passkey
}

/**
 * The account's signer for `passkeys`, which picks its key at each use with `signerFor`. So once
 * Face ID or the fingerprints change, the next payment asks the passkey, with the account still
 * open. Only an account with two keys reads the phone's. A payment's auth witness that the phone
 * can't approve now, such as in a lockout, goes to the passkey. A signature over a challenge stays
 * with the key its caller read, so it fails then. The payment hears which key asks. While
 * `rooted()`, as while a key's add runs on the account, the signer reports the passkey and signs
 * challenges with it, since the add reads the account's root from it. Payments still pick their key.
 */
export function accountSigner(
  passkeys: readonly string[],
  passkey: Signer,
  phone: PhoneKeyHost | undefined,
  hear: PaymentStage["hear"],
  rooted: () => boolean = () => false,
): WebAuthnAlphaAuthProvider {
  const over = ({ pubkey, sign }: Signer, phoneKey = false) => {
    const key = Buffer.from(pubkey, "hex")
    const heard: PaymentStage["hear"] = phoneKey
      ? (event) => hear(event.kind === "asked" ? { kind: "asked", phoneKey } : event)
      : hear
    return [
      key.subarray(0, 32),
      key.subarray(32),
      passkeySigner(sign, key, heard),
      passkeys,
    ] as const
  }
  const own = new WebAuthnAlphaAuthProvider(...over(passkey))
  // The account lists one phone key at most.
  let phoneSide: WebAuthnAlphaAuthProvider | undefined
  // A signature over a challenge goes with the key its caller read just before, as Oxide's does.
  let read: WebAuthnAlphaAuthProvider | undefined
  const picked = async () => {
    const ready = passkeys.length > 1 ? await readyPhoneKey(phone) : undefined
    const signer = signerFor(passkeys, ready, passkey)
    return signer === passkey
      ? own
      : (phoneSide ??= new WebAuthnAlphaAuthProvider(...over(signer, true)))
  }
  const reported = () => (rooted() ? Promise.resolve(own) : picked())
  // A WebAuthn provider still, which front-core's Oxide signatures need.
  return new (class extends WebAuthnAlphaAuthProvider {
    override async getPubkeys() {
      read = await reported()
      return read.getPubkeys()
    }
    override async signChallenge(challenge: Buffer, opts?: SignChallengeOptions) {
      return (read ?? (await reported())).signChallenge(challenge, opts)
    }
    override async createAuthWit(messageHash: Fr, opts?: SignChallengeOptions) {
      const signer = await picked()
      try {
        return await signer.createAuthWit(messageHash, opts)
      } catch (e) {
        if (signer === own || !(e instanceof Error && e.cause instanceof PhoneKeyUnavailable))
          throw e
        return own.createAuthWit(messageHash, opts)
      }
    }
  })(...over(passkey))
}
