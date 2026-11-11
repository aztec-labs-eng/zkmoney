/**
 * Links the zk.money keyboard to the account as a backup key. The pairing arrives one of two ways:
 * the keyboard's app opens `/link-device#<pairing>`, or it scans the wallet's QR and sends an offer
 * over XMTP. It is stashed for the tab, the add takes it in place of a new passkey, and once the
 * key is on the account the keyboard gets its keys back: over XMTP on the offer's DM, or through
 * its URL scheme.
 */
import {
  base64UrlToBytes,
  bytesToBase64Url,
  type BackupPasskeyCreation,
} from "@obsidion/passkey-web"
import { deviceLinkEnabled } from "../../config/features"
import type { BackupCreationDriver } from "../../platform/auth/backupCreation"
import { WalletError } from "@obsidion/core/errors"
import { tabStash } from "../../platform/storage/tabStash"
import { leavePage } from "../../platform/storage/walletStorage"
import { getXmtpSender } from "../../platform/xmtp/xmtpLifecycle"

export const DEVICE_LINK_PATH = "/link-device"
const STASH_KEY = "obsidion.pending-device-link"
/** Set once the Passkeys sheet opened for the stashed pairing, so the wallet sends the user there once. */
const SHOWN_KEY = "zkm.once.deviceLinkShown"
const KEYBOARD_LINK_URL = "zkmkeyboard://link"
const KEYBOARD_PAIR_URL = "zkmkeyboard://pair"

/** What the keyboard hands over: its Secure Enclave key, the secret its key is sealed under, and its credential id. */
export interface DevicePairing {
  /** 64 bytes x‖y, hex. */
  pubkey: string
  /** 32 bytes, hex. Seals the master key, so it is a secret. */
  prf: string
  credentialId: string
}

/** Where the keys go back over XMTP: the DM the keyboard's offer came in, and the offer's code. */
export interface DeviceLinkReply {
  conversationId: string
  code: string
}

type TabStash = Pick<typeof tabStash, "get" | "set" | "remove">

const HEX = /^[0-9a-f]+$/i
const isHex = (value: unknown, bytes: number): value is string =>
  typeof value === "string" && value.length === bytes * 2 && HEX.test(value)

function asPairing(value: unknown): DevicePairing | null {
  if (typeof value !== "object" || value === null) return null
  const { pubkey, prf, credentialId } = value as Record<string, unknown>
  if (!isHex(pubkey, 64) || !isHex(prf, 32)) return null
  if (typeof credentialId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(credentialId)) return null
  return { pubkey: pubkey.toLowerCase(), prf: prf.toLowerCase(), credentialId }
}

/** The pairing in a `#<base64url json>` fragment, or null when there is none or it is malformed. */
export function decodePairing(hash: string): DevicePairing | null {
  if (hash.length < 2) return null
  try {
    return asPairing(JSON.parse(new TextDecoder().decode(base64UrlToBytes(hash.slice(1)))))
  } catch {
    return null
  }
}

export function encodePairing(pairing: DevicePairing): string {
  return `#${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(pairing)))}`
}

/** Stashes an inbound link's pairing; true when the location was one. */
export function captureDeviceLink(
  loc: { pathname: string; hash: string },
  stash: TabStash,
): boolean {
  if (loc.pathname !== DEVICE_LINK_PATH) return false
  const pairing = decodePairing(loc.hash)
  if (pairing) {
    stash.set(STASH_KEY, JSON.stringify(pairing))
    stash.remove(SHOWN_KEY)
  }
  return true
}

/** Stashes a pairing the keyboard sent over XMTP, with where its keys go back. */
export function stashDeviceLink(
  pairing: DevicePairing,
  reply: DeviceLinkReply,
  stash: TabStash = tabStash,
): void {
  stash.set(STASH_KEY, JSON.stringify({ ...pairing, reply }))
  stash.remove(SHOWN_KEY)
}

/** The stashed pairing's XMTP reply, when it came that way. */
export function pendingDeviceLinkReply(stash: TabStash = tabStash): DeviceLinkReply | null {
  try {
    const { reply } = (JSON.parse(stash.get(STASH_KEY) ?? "null") ?? {}) as { reply?: unknown }
    if (typeof reply !== "object" || reply === null) return null
    const { conversationId, code } = reply as Record<string, unknown>
    return typeof conversationId === "string" && isHex(code, 16) ? { conversationId, code } : null
  } catch {
    return null
  }
}

/** What the wallet's QR says: where the keyboard's app sends its offer, and the code to send. */
export function pairUrl(to: string, code: string, env: string): string {
  const body = new TextEncoder().encode(JSON.stringify({ to, code, env }))
  return `${KEYBOARD_PAIR_URL}#${bytesToBase64Url(body)}`
}

/** The stashed pairing; it stays until the keyboard has its keys or the user drops it. */
export function pendingDeviceLink(stash: TabStash = tabStash): DevicePairing | null {
  try {
    return asPairing(JSON.parse(stash.get(STASH_KEY) ?? "null"))
  } catch {
    return null
  }
}

export function dropDeviceLink(stash: TabStash = tabStash): void {
  stash.remove(STASH_KEY)
  stash.remove(SHOWN_KEY)
}

/** Browser entry for App: stash, then go to Settings with the pairing out of the URL and history. */
export function stashInboundDeviceLink(): void {
  if (deviceLinkEnabled && captureDeviceLink(window.location, tabStash)) {
    history.replaceState(null, "", "/settings")
  }
}

/** The pairing waiting for this tab, with the feature on. */
export const deviceLinkWaiting = (stash: TabStash = tabStash) =>
  deviceLinkEnabled ? pendingDeviceLink(stash) : null

export const deviceLinkUnseen = (stash: TabStash = tabStash) =>
  stash.get(SHOWN_KEY) === null && deviceLinkWaiting(stash) !== null

/** Settings asks on mount whether to open the Passkeys sheet for a waiting link. */
export function openDeviceLink(stash: TabStash = tabStash): boolean {
  if (!deviceLinkUnseen(stash)) return false
  stash.set(SHOWN_KEY, "1")
  return true
}

/** Takes the keyboard's key as the backup passkey: nothing is created on this device. */
export function pairingBackupDriver(pairing: DevicePairing): BackupCreationDriver {
  return async () =>
    ({
      created: {
        credentialId: pairing.credentialId,
        pubkey: Uint8Array.from(Buffer.from(pairing.pubkey, "hex")),
        transports: ["internal"],
        authenticatorAttachment: "platform",
        userHandle: base64UrlToBytes(pairing.credentialId),
      },
      slot: "first",
      prfOutput: Uint8Array.from(Buffer.from(pairing.prf, "hex")),
      securityKey: false,
      facts: { provider: "other" },
    } satisfies BackupPasskeyCreation)
}

/** What the keyboard needs to open the master key and sign for the account. */
export interface KeyboardKeys {
  owner: string
  /** The sign-up passkey's key, 64 bytes hex. */
  root: string
  envelope: string
  credentialId: string
  /** The account's L2 address. */
  address: string
  tag?: string
}

/** The keyboard's keys once its key carries an envelope on the account; null until then. */
export function keyboardHandBack(
  rows: readonly { pubkeyHex: string; label: string; envelopeHex?: string }[],
  owner: string,
  pairing: DevicePairing,
  address: string | undefined,
  tag?: string,
): KeyboardKeys | null {
  const own = rows.find((row) => row.pubkeyHex.toLowerCase() === pairing.pubkey)
  const root = rows.find((row) => row.label === "Sign-up")
  if (!own?.envelopeHex || !root || !address) return null
  return {
    owner,
    root: root.pubkeyHex,
    envelope: own.envelopeHex,
    credentialId: pairing.credentialId,
    address,
    ...(tag && { tag }),
  }
}

export function keyboardLinkUrl(keys: KeyboardKeys): string {
  return `${KEYBOARD_LINK_URL}#${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(keys)))}`
}

/** Hands the keys back the way the pairing came, then forgets the pairing. */
export async function handBackKeyboardKeys(keys: KeyboardKeys): Promise<void> {
  const reply = pendingDeviceLinkReply()
  if (!reply) {
    dropDeviceLink()
    return leavePage(keyboardLinkUrl(keys))
  }
  const sender = getXmtpSender()
  if (!sender) throw new WalletError("messaging.starting", "no messaging client in this tab")
  await sender.sendDeviceLinkKeys(reply.conversationId, { kind: "keys", code: reply.code, ...keys })
  dropDeviceLink()
}
