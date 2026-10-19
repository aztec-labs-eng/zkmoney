/**
 * How a group's roster travels between devices. A group has no contract and no escrow, so nothing
 * on chain can be read to learn who is in it — the creator states the roster, and every member's
 * device stores the same one. Without that agreement `groupNets` throws on the first entry naming
 * somebody the reader has never heard of, which is the honest failure but a useless screen.
 *
 * The manifest rides the `link` field of the existing invite rail, so a group reuses the pot
 * lifecycle exactly: an invite per member, then the roster announcement once joins deliver their
 * signing keys. It carries no secret and unlocks no money — a stranger holding one learns a list of
 * tags and can still record nothing, because every entry is verified against the roster's keys.
 *
 * Encoding is delimited rather than JSON so a full ten-member roster with keys and addresses stays
 * inside the wire's `link` cap. Fail-closed: anything malformed reads as `null`.
 */
import { POT_NAME_MAX_BYTES, sanitizePotName } from "@obsidion/front-core"
import { PAYMENT_REQUEST_LINK_MAX_LEN } from "@obsidion/sdk"
import { MAX_GROUP_MEMBERS, normalizeTag, type GroupMember } from "./groupStore"

/** Version prefix. A manifest a device cannot read is dropped, never guessed at. */
const VERSION = "g1"

/** In-app path a group manifest resolves to. */
export const GROUP_PATH = "/groups"

export type GroupView = "setup" | "chat" | "settle" | "pot"

/** In-app route to one group screen. The fragment is the group id. */
export const groupRoute = (groupId: string, view?: GroupView): string =>
  `${GROUP_PATH}${view ? `/${view}` : ""}#${groupId}`

const TAG = /^[a-z0-9_-]{1,64}$/
const PUBKEY = /^[0-9a-f]{128}$/
const ADDRESS = /^[0-9a-f]{64}$/
const GROUP_ID = /^[0-9]+-[a-z0-9]+$/

export interface GroupManifest {
  groupId: string
  name?: string
  members: GroupMember[]
}

/** Base64url, so a name with a dot, a tilde or a space survives the delimiters. */
function encodeName(name: string): string {
  const bytes = new TextEncoder().encode(name)
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function decodeName(encoded: string): string | undefined {
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/")
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    return sanitizePotName(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

const hex = (value: string | undefined, shape: RegExp): string => {
  const stripped = (value ?? "").toLowerCase().replace(/^0x/, "")
  return shape.test(stripped) ? stripped : ""
}

/** `g1.<groupId>.<nameB64>.<tag>:<pubkey>:<address>~…` — empty parts for what is not known yet. */
export function encodeGroupManifest(manifest: GroupManifest): string {
  const name = sanitizePotName(manifest.name)
  const roster = manifest.members
    .slice(0, MAX_GROUP_MEMBERS)
    .map((m) =>
      [normalizeTag(m.tag), hex(m.signerPubkey, PUBKEY), hex(m.address, ADDRESS)].join(":"),
    )
    .join("~")
  return [VERSION, manifest.groupId, name ? encodeName(name) : "", roster].join(".")
}

/** Fail-closed: an unreadable manifest, or one whose roster has a bad member, reads as null. */
export function parseGroupManifest(value: string): GroupManifest | null {
  const parts = value.replace(/^#/, "").split(".")
  if (parts.length !== 4) return null
  const [version, groupId, name, roster] = parts
  if (version !== VERSION || !groupId || !GROUP_ID.test(groupId) || !roster) return null

  const members: GroupMember[] = []
  for (const entry of roster.split("~")) {
    const [rawTag, pubkey, address] = entry.split(":")
    const tag = normalizeTag(rawTag ?? "")
    if (!TAG.test(tag) || members.some((m) => m.tag === tag)) return null
    if (pubkey === undefined || address === undefined) return null
    if (pubkey !== "" && !PUBKEY.test(pubkey)) return null
    if (address !== "" && !ADDRESS.test(address)) return null
    members.push({
      tag,
      ...(pubkey ? { signerPubkey: `0x${pubkey}` } : {}),
      ...(address ? { address: `0x${address}` } : {}),
    })
  }
  if (members.length === 0 || members.length > MAX_GROUP_MEMBERS) return null
  return { groupId, ...(name ? { name: decodeName(name) } : {}), members }
}

/** The URL the roster announcement carries. */
export function groupManifestUrl(origin: string, manifest: GroupManifest): string {
  return `${origin}${GROUP_PATH}#${encodeGroupManifest(manifest)}`
}

/** The manifest inside an announced link, or null when the link is not one. */
export function manifestFromUrl(url: string): GroupManifest | null {
  const hash = url.indexOf("#")
  if (hash < 0 || hash === url.length - 1) return null
  return parseGroupManifest(url.slice(hash + 1))
}

/**
 * Whether a manifest URL still fits the wire's `link` cap. A roster is bounded at ten members with
 * tags of at most 64 characters, so this only trips on an origin nobody runs — but a silently
 * dropped announcement would leave members unable to verify each other, so it is checked.
 */
export function manifestUrlFits(url: string): boolean {
  return url.length <= PAYMENT_REQUEST_LINK_MAX_LEN
}

/** Trims a typed group name to the wire's byte cap without splitting a character in half. */
export function clampGroupName(value: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(value).length <= POT_NAME_MAX_BYTES) return value
  let out = ""
  for (const char of value) {
    if (encoder.encode(out + char).length > POT_NAME_MAX_BYTES) break
    out += char
  }
  return out
}
