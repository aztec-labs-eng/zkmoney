import { bestEffort } from "@obsidion/core/errors"
import type { InstalledPasskey } from "@obsidion/front-core/headless"
import {
  base64UrlToBytes,
  hexToBytes,
  parseAuthenticatorDataFlags,
  providerNameFor,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import type { PasskeyByTagLookup } from "@obsidion/wallet-features/flows/onboarding/findPasskeyByTag"
import type { EngineProtection, PasskeyAssertion, ProtectionKey, SignUpPasskey } from "../protocol"
import { accountPhoneKey, listed, type AccountPhone } from "./phoneKey"

/** The first bytes of every phone key's credential id, `zkpk`, which name it on the account. */
const PHONE_KEY_MARK = [0x7a, 0x6b, 0x70, 0x6b]

/** Whether a credential id, base64url, is a phone key's: it starts with the phone key's mark. */
export function isPhoneKeyId(credentialId: string): boolean {
  const bytes = base64UrlToBytes(credentialId)
  return PHONE_KEY_MARK.every((byte, i) => bytes[i] === byte)
}

/** What Account protection rates a sign-up's passkey on, from the answer that created it. */
export function passkeyFacts({
  created,
  securityKey,
  backupEligible,
}: Pick<PasskeyCreation, "securityKey" | "backupEligible"> & {
  created: { aaguid?: string }
}): SignUpPasskey {
  const manager = providerNameFor(created.aaguid)
  return { ...(manager && { manager }), securityKey, deviceBound: !backupEligible }
}

/**
 * What Account protection rates the passkey of a sign-in answer on: a security key answers from
 * outside the phone and never syncs, and a passkey whose backup-eligible flag is false lives on one
 * device. A synced passkey that answers from another phone, by QR code, is no security key. The
 * answer names no manager.
 */
export function answerFacts(answer: PasskeyAssertion): SignUpPasskey {
  const { backupEligible } = parseAuthenticatorDataFlags(hexToBytes(answer.authenticatorData))
  return {
    securityKey: answer.attachment === "cross-platform" && !backupEligible,
    deviceBound: !backupEligible,
  }
}

/** What the account's protection reads: its keys, and where to read what each one is. */
export interface ProtectionSources {
  /** Every key the account lists, 64 bytes x‖y hex. */
  passkeys: readonly string[]
  /** The key of the passkey that signed in. */
  pubkeyHex: string
  backup?: true
  passkey?: SignUpPasskey
  byPhoneKey?: true
  /** The account's phone key on this phone. */
  phoneKey?: AccountPhone
  /** The account's keys on L1, under its @tag. */
  byTag(): Promise<PasskeyByTagLookup>
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The account's protection. When a backup signed in, the other key is the account's first passkey.
 * Otherwise this phone's phone key says whether it is the other key, and the chain's record of the
 * other key says whether another phone made it. A phone key that logged in is the other key
 * whatever else the account lists.
 */
export async function protectionOf(sources: ProtectionSources): Promise<EngineProtection> {
  const { passkey, backup, byPhoneKey } = sources
  const shown: EngineProtection = {
    ...(passkey && { passkey }),
    ...(backup && { backup }),
    ...(byPhoneKey && { byPhoneKey }),
  }
  const others = sources.passkeys.filter((key) => !same(key, sources.pubkeyHex))
  const [other] = others
  if (!other) return shown
  if (backup && !byPhoneKey) return { ...shown, second: "passkey" }
  return { ...shown, second: await secondKey(sources, other, byPhoneKey ? others : [other]) }
}

/** This phone's phone key when `among` lists it, else what the chain says `other` is. */
async function secondKey(
  sources: ProtectionSources,
  other: string,
  among: readonly string[],
): Promise<ProtectionKey> {
  const { phoneKey } = sources
  const phone = phoneKey && (await accountPhoneKey(phoneKey.host, phoneKey.slot, sources.passkeys))
  if (phone && listed(among, phone.pubkey))
    return phone.state === "invalidated" ? "stopped" : "phoneKey"
  const read = await bestEffort("unknown", sources.byTag())
  const key =
    read?.kind === "resolved" ? read.keys.find((k) => same(k.pubkeyHex, other)) : undefined
  const kind = key ? keyKind(key) : "unread"
  // A phone key may be this phone's own while this phone's didn't read.
  return kind === "otherPhone" && sources.phoneKey && !phone ? "unread" : kind
}

/** A key the account lists: a phone key by its credential id's mark, else a passkey. */
function keyKind({ parsed }: InstalledPasskey): ProtectionKey {
  if (parsed.kind === "unknown") return "unread"
  const id = parsed.kind === "envelope-prefixed" ? parsed.credentialId : undefined
  return id && isPhoneKeyId(id) ? "otherPhone" : "passkey"
}
