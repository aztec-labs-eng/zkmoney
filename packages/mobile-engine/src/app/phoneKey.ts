import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { base64UrlToBytes, bytesToBase64Url, bytesToHex, hexToBytes } from "@obsidion/passkey-web"
import { WebAuthnAlphaAuthProvider, type SignChallengeOptions } from "@obsidion/sdk"
import { makeSignupBackup } from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import { isPhoneKeyUnavailable, type NativeSign, type PhoneKeyHost } from "../platform/host"
import type { SecondKey } from "../platform/secondKey"
import type { MadePhoneKey, PhoneKeyState } from "../protocol"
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

/** What a slot's hash starts with, before the account's master key. */
const SLOT_DOMAIN = new TextEncoder().encode("zk.money phone key slot")

/**
 * The slot of the phone key of the account whose master key is `msk`: the first 16 bytes of a hash
 * of it, as hex. Each account on the phone has a slot of its own, and the master key stays the same
 * when a key's add moves the account to a new address.
 */
export async function phoneKeySlot(msk: Fr): Promise<string> {
  const named = new Uint8Array([...SLOT_DOMAIN, ...msk.toBuffer()])
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", named))
  return bytesToHex(hash.subarray(0, 16))
}

/** The slot of the one key a phone made before accounts had slots. */
const SLOTLESS = ""

/** An account's phone key, and the slot it sits in. */
export type AccountPhoneKey = PhoneKeyState & { slot: string }

/** Whether `passkeys` lists `pubkey`. */
export const listed = (passkeys: readonly string[], pubkey: string | undefined) =>
  !!pubkey && passkeys.some((key) => key.toLowerCase() === pubkey.toLowerCase())

/**
 * The phone key of the account in `slot`, which lists `passkeys`: the key in its slot, else the
 * key a phone made before accounts had slots, when the account lists it. Undefined when the phone
 * can't say.
 */
export async function accountPhoneKey(
  host: PhoneKeyHost | undefined,
  slot: string,
  passkeys: readonly string[],
): Promise<AccountPhoneKey | undefined> {
  const own = host && (await bestEffort("unknown", host.state(slot)))
  if (!host || !own) return undefined
  // Only an account with two keys may list the key from before slots.
  if (own.state !== "none" || passkeys.length < 2) return { ...own, slot }
  const slotless = await bestEffort("unknown", host.state(SLOTLESS))
  if (!slotless) return undefined
  return listed(passkeys, slotless.pubkey) ? { ...slotless, slot: SLOTLESS } : { ...own, slot }
}

/**
 * Whether the account in `slot`, which lists `passkeys`, may make a phone key: it has none, one
 * that signs no more, or one in its slot that it doesn't list and that no running add of its holds
 * (`adding`, the add's credential id), which the new key replaces. False when the phone can't say.
 */
export async function phoneKeyFree(
  host: PhoneKeyHost | undefined,
  slot: string,
  passkeys: readonly string[],
  adding?: string,
): Promise<boolean> {
  const key = await accountPhoneKey(host, slot, passkeys)
  if (!key) return false
  if (key.state === "none" || key.state === "invalidated") return true
  return !listed(passkeys, key.pubkey) && key.credentialId !== adding
}

/**
 * The keys of the phone keys an account with one of the master keys `msks` may list beside its
 * passkey: each one's slot's, and the key a phone made before accounts had slots. A new account
 * this phone holds may list one.
 */
export async function phoneKeysFor(
  host: PhoneKeyHost | undefined,
  msks: readonly Fr[],
): Promise<string[]> {
  if (!host) return []
  const slots = [...(await Promise.all(msks.map(phoneKeySlot))), SLOTLESS]
  const reads = await Promise.all(slots.map((slot) => bestEffort("unknown", host.state(slot))))
  return reads.flatMap((read) => (read?.pubkey ? [read.pubkey] : []))
}

/** A key that signs for the account: its 64 bytes x‖y hex, and the app's signer for it. */
export interface Signer {
  pubkey: string
  sign: NativeSign | undefined
}

/** An account's phone key on this phone: the app's phone keys, and the account's slot. */
export interface AccountPhone {
  host: PhoneKeyHost
  slot: string
}

/**
 * The account's phone key, while it can sign: not after Face ID or the fingerprints changed. A
 * phone that can't say signs with the passkey.
 */
export async function readyPhoneKey(
  phone: AccountPhone | undefined,
  passkeys: readonly string[],
): Promise<Signer | undefined> {
  const key = phone && (await accountPhoneKey(phone.host, phone.slot, passkeys))
  return phone && key?.state === "ready" && key.pubkey
    ? { pubkey: key.pubkey, sign: (hash) => phone.host.sign(key.slot, hash) }
    : undefined
}

/** What signs for the account of `passkeys`: the phone key when the account lists it, else `passkey`. */
export function signerFor(
  passkeys: readonly string[],
  phone: Signer | undefined,
  passkey: Signer,
): Signer {
  return phone && listed(passkeys, phone.pubkey) ? phone : passkey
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
  phone: AccountPhone | undefined,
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
    const ready = passkeys.length > 1 ? await readyPhoneKey(phone, passkeys) : undefined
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
        if (signer === own || !(e instanceof Error && isPhoneKeyUnavailable(e.cause))) throw e
        return own.createAuthWit(messageHash, opts)
      }
    }
  })(...over(passkey))
}
