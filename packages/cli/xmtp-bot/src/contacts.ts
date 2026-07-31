/**
 * Bot-side recipient resolution: contact store first (populated by handshake
 * scans and connect-backs), Registry forward-resolve as the fallback. The
 * retired ens-gateway is not consulted.
 */

import { ContactStorage } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import type { Contact } from "@obsidion/front-core/dist/core/storages/ContactStorage.js"
import type { IStorageAdapter } from "@obsidion/front-core/dist/core/storages/adapter.js"
import type { RegistryTagResolution } from "@obsidion/front-core/dist/core/services/RegistryTagResolver.js"
import type { HandshakeInlinePacket } from "./handshake.ts"
import { log } from "./log.ts"

export interface ResolvedRecipient {
  tag: string
  l2Address: string
  xmtpAddress: string | null
}

// The Contact shape has no XMTP field; the bot keeps its own tag→handle map
// learned from handshake scans (the Registry binding is the other source).
const XMTP_BINDINGS_KEY = "bot.xmtpBindings"

async function readBindings(storage: IStorageAdapter): Promise<Record<string, string>> {
  try {
    return JSON.parse((await storage.getItem(XMTP_BINDINGS_KEY)) ?? "{}")
  } catch {
    return {}
  }
}

export async function saveXmtpBinding(
  storage: IStorageAdapter,
  key: string,
  xmtpAddress: string,
): Promise<void> {
  const map = await readBindings(storage)
  map[key.toLowerCase()] = xmtpAddress
  await storage.setItem(XMTP_BINDINGS_KEY, JSON.stringify(map))
}

export async function lookupXmtpBinding(
  storage: IStorageAdapter,
  key: string,
): Promise<string | null> {
  return (await readBindings(storage))[key.toLowerCase()] ?? null
}

/** Persist the peer identity a scanned handshake packet carries (sharer side of the link). */
export async function persistScannedContact(
  contacts: ContactStorage,
  storage: IStorageAdapter,
  packet: HandshakeInlinePacket,
  linkName: string | null,
): Promise<void> {
  const tag = linkName ?? undefined
  const entry: Contact = {
    name: tag ?? packet.xmtpHandle,
    address: packet.l2Address ?? packet.xmtpHandle,
    addressKind: packet.l2Address ? "aztec-l2" : "pending-handshake",
    tag,
    provenance: "qr-scan",
  } as Contact
  await contacts.addOrMergeContact(entry)
  if (tag) await saveXmtpBinding(storage, tag, packet.xmtpHandle)
  if (packet.l2Address) await saveXmtpBinding(storage, packet.l2Address, packet.xmtpHandle)
  log.raw({
    kind: "contact-saved",
    tag: tag ?? null,
    l2Address: packet.l2Address ?? null,
    xmtpHandle: packet.xmtpHandle,
  })
}

/**
 * Resolve a send/request recipient: exact contact-store hit (tag match with a
 * real L2 address) first, else Registry forward-resolution. Throws with both
 * paths named when neither finds the peer.
 */
export async function resolveRecipient(args: {
  recipient: string
  contacts: ContactStorage
  storage: IStorageAdapter
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
}): Promise<ResolvedRecipient> {
  const entries = await args.contacts.getEntries().catch(() => [] as Contact[])
  const contact = entries.find(
    (e) =>
      e.tag === args.recipient &&
      (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
      e.address.startsWith("0x") &&
      e.address.length > 42,
  )
  // The store never carries an XMTP binding for L2 rows; the Registry does. Try it for
  // the binding but fall back to the stored L2 address when the Registry misses.
  let resolution: RegistryTagResolution | null = null
  try {
    resolution = await args.resolveTag(args.recipient)
  } catch (err) {
    if (!contact) throw err
  }
  const localBinding = await lookupXmtpBinding(args.storage, args.recipient)
  if (resolution?.status === "resolved") {
    return {
      tag: args.recipient,
      l2Address: resolution.l2Address,
      xmtpAddress: resolution.xmtpAddress ?? localBinding,
    }
  }
  if (contact) {
    return { tag: args.recipient, l2Address: contact.address, xmtpAddress: localBinding }
  }
  throw new Error(
    `Recipient "${args.recipient}" not found: no contact-store entry with an L2 address ` +
      `(handshake first) and no Registry record (status: ${resolution?.status ?? "error"}).`,
  )
}
