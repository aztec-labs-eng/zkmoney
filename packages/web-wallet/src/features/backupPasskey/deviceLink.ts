/**
 * Links the zk.money keyboard to the account as a backup key. The keyboard's host app opens
 * `/link-device#<pairing>`; the pairing is stashed for the tab before any gate redirect, the add
 * takes it in place of a new passkey, and once the key is on the account the keyboard gets its keys
 * back through its URL scheme.
 */
import {
  base64UrlToBytes,
  bytesToBase64Url,
  type BackupPasskeyCreation,
} from "@obsidion/passkey-web"
import { deviceLinkEnabled } from "../../config/features"
import type { BackupCreationDriver } from "../../platform/auth/backupCreation"
import { tabStash } from "../../platform/storage/tabStash"

export const DEVICE_LINK_PATH = "/link-device"
const STASH_KEY = "obsidion.pending-device-link"
/** Set once the Passkeys sheet opened for the stashed pairing, so the wallet sends the user there once. */
const SHOWN_KEY = "zkm.once.deviceLinkShown"
const KEYBOARD_LINK_URL = "zkmkeyboard://link"

/** What the keyboard hands over: its Secure Enclave key, the secret its key is sealed under, and its credential id. */
export interface DevicePairing {
  /** 64 bytes x‖y, hex. */
  pubkey: string
  /** 32 bytes, hex. Seals the master key, so it is a secret. */
  prf: string
  credentialId: string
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
interface KeyboardKeys {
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
export function keyboardHandBackUrl(
  rows: readonly { pubkeyHex: string; label: string; envelopeHex?: string }[],
  owner: string,
  pairing: DevicePairing,
  address: string | undefined,
  tag?: string,
): string | null {
  const own = rows.find((row) => row.pubkeyHex.toLowerCase() === pairing.pubkey)
  const root = rows.find((row) => row.label === "Sign-up")
  if (!own?.envelopeHex || !root || !address) return null
  return keyboardLinkUrl({
    owner,
    root: root.pubkeyHex,
    envelope: own.envelopeHex,
    credentialId: pairing.credentialId,
    address,
    ...(tag && { tag }),
  })
}

function keyboardLinkUrl(keys: KeyboardKeys): string {
  return `${KEYBOARD_LINK_URL}#${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(keys)))}`
}
