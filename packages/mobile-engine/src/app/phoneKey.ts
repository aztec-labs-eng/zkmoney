import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { base64UrlToBytes, bytesToBase64Url, bytesToHex, hexToBytes } from "@obsidion/passkey-web"
import { makeSignupBackup } from "@obsidion/wallet-features/flows/backupPasskey/signupBackupAdd"
import type { PhoneKeyHost } from "../platform/host"
import type { SecondKey } from "../platform/secondKey"
import type { MadePhoneKey, PhoneKeyState } from "../protocol"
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
 * that signs no more, or one in its slot that it doesn't list, which the new key replaces. False
 * when the phone can't say.
 */
export async function phoneKeyFree(
  host: PhoneKeyHost | undefined,
  slot: string,
  passkeys: readonly string[],
): Promise<boolean> {
  const key = await accountPhoneKey(host, slot, passkeys)
  if (!key) return false
  return key.state === "none" || key.state === "invalidated" || !listed(passkeys, key.pubkey)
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
