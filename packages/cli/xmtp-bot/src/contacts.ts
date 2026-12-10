/**
 * Bot-side contacts: a scanned link's sharer is saved only when the Registry confirms its tag or has
 * no record of it, and a send's recipient is the Registry's record of the tag, else a scanned
 * contact when the Registry has none. The retired ens-gateway is not consulted.
 */

import {
  WalletError,
  previewQRHandshake,
  tagVouched,
  type Contact,
  type Contacts,
  type IStorageAdapter,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { decodeInline, type HandshakeInlinePacket } from "./handshake.ts"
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

/** The Registry's record of `tag`, with an invalid tag read as unregistered. A failed read throws. */
async function readTag(
  resolveTag: (tag: string) => Promise<RegistryTagResolution>,
  tag: string,
): Promise<RegistryTagResolution> {
  try {
    return await resolveTag(tag)
  } catch (err) {
    if (err instanceof WalletError && err.code === "name.invalid") return { status: "notFound" }
    throw err
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * Save the sharer of a scanned connect link, as the wallet's scanner does: front-core's
 * `previewQRHandshake` checks the link's tag in the Registry, then the sharer is saved with the
 * XMTP handle the link carries. Throws, saving nothing, when the Registry contradicts the tag, holds
 * it on another rollup, or can't be read, when a link the Registry can't confirm names a tag already
 * bound to another inbox, and when the book keeps another contact for the link. A confirmed link
 * moves a contact held under its tag to the Registry's address and marks it verified, unless another
 * contact holds that address. Returns null for the bot's own link.
 */
export async function saveScannedContact(args: {
  link: string
  contacts: Pick<Contacts, "addOrMergeContact" | "updateL2Address" | "all">
  storage: IStorageAdapter
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
  ownXmtpAddress: string
}): Promise<HandshakeInlinePacket | null> {
  let packet: HandshakeInlinePacket | undefined
  const previewed = await previewQRHandshake(args.link, {
    decodeInline: (encoded) => {
      packet = decodeInline(encoded)
      log.raw({
        kind: "connect-resolved",
        tag: packet.tag ?? null,
        version: packet.version,
        xmtpHandle: packet.xmtpHandle,
        uuid: packet.uuid,
        l2Address: packet.l2Address ?? null,
        time: packet.time ?? null,
      })
      return packet
    },
    verifyTag: (tag) => readTag(args.resolveTag, tag),
    isSelfScan: (scanned) => scanned.xmtpHandle.toLowerCase() === args.ownXmtpAddress.toLowerCase(),
    log: (msg, ...rest) => log.debug(msg, rest.length ? { detail: rest } : undefined),
  })
  const tag = packet?.tag
  switch (previewed.kind) {
    case "not-a-connect":
      throw new Error(
        `Not a handshake link: "${args.link}". Expected <host>.zk.money/connect#<packet>`,
      )
    case "self-scan":
      return null
    case "error":
      if (previewed.code === "connect.unchecked") {
        throw new Error(
          `Couldn't check @${tag} in the Registry, so the contact was not saved. ${
            previewed.detail ?? ""
          }`.trim(),
        )
      }
      if (previewed.code === "connect.tagMismatch") {
        throw new Error(
          `The Registry doesn't confirm @${tag} for this link, so the contact was not saved.`,
        )
      }
      throw new Error("Failed to decode handshake packet (invalid / tampered).")
  }

  const { contact: entry, packet: scanned, verified } = previewed.preview
  if (tag && !verified) {
    const bound = await lookupXmtpBinding(args.storage, tag)
    if (bound && bound.toLowerCase() !== scanned.xmtpHandle.toLowerCase()) {
      throw new Error(
        `Not saved: @${tag} is bound to another inbox, and the Registry can't confirm this link.`,
      )
    }
  }
  let saved = await args.contacts.addOrMergeContact(entry)
  if (tag && verified && saved.tag?.toLowerCase() === tag.toLowerCase()) {
    await args.contacts.updateL2Address(tag, entry.address)
    saved = (await args.contacts.all()).find((e) => e.tag === tag) ?? saved
  }
  if (
    (entry.tag && saved.tag?.toLowerCase() !== entry.tag.toLowerCase()) ||
    saved.address.toLowerCase() !== entry.address.toLowerCase()
  ) {
    throw new Error(
      `Not saved: the contact book already holds ${saved.tag ? `@${saved.tag}` : saved.name} at ` +
        `${saved.address}, which this link doesn't match.`,
    )
  }
  if (tag) await saveXmtpBinding(args.storage, tag, scanned.xmtpHandle)
  if (scanned.l2Address) await saveXmtpBinding(args.storage, scanned.l2Address, scanned.xmtpHandle)
  log.raw({
    kind: "contact-saved",
    tag: scanned.tag ?? null,
    l2Address: scanned.l2Address ?? null,
    xmtpHandle: scanned.xmtpHandle,
    verified: saved.verified === true,
  })
  return scanned
}

/**
 * The tag of the L2 contact at `l2Address`, when the Registry vouched for it. A scan the Registry
 * didn't confirm names no transfer.
 */
export async function vouchedTagAt(
  contacts: Pick<Contacts, "all">,
  l2Address: string,
): Promise<{ tag: string } | null> {
  try {
    const needle = l2Address.toLowerCase()
    const match = (await contacts.all()).find(
      (e) =>
        e.tag &&
        (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
        e.address.toLowerCase() === needle &&
        tagVouched(e),
    )
    return match?.tag ? { tag: match.tag } : null
  } catch {
    return null
  }
}

/**
 * Resolve a send/request recipient from the Registry. A tag it has no record of reaches a scanned
 * contact with that tag and an L2 address. A record on another rollup, or a failed read, refuses
 * the send.
 */
export async function resolveRecipient(args: {
  recipient: string
  contacts: Pick<Contacts, "all">
  storage: IStorageAdapter
  resolveTag: (tag: string) => Promise<RegistryTagResolution>
}): Promise<ResolvedRecipient> {
  const tag = args.recipient
  let resolution: RegistryTagResolution
  try {
    resolution = await readTag(args.resolveTag, tag)
  } catch (err) {
    throw new Error(`Couldn't check @${tag} in the Registry, so nothing was sent. ${message(err)}`)
  }
  if (resolution.status === "resolved") {
    return { tag, l2Address: resolution.l2Address, xmtpAddress: resolution.xmtpAddress }
  }
  if (resolution.status === "staleRollup") {
    throw new Error(`@${tag}'s Registry record is for another rollup, so nothing was sent.`)
  }
  const entries = await args.contacts.all().catch((): readonly Contact[] => [])
  const contact = entries.find(
    (e) =>
      e.tag === tag &&
      (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
      e.address.startsWith("0x") &&
      e.address.length > 42,
  )
  if (contact) {
    return {
      tag,
      l2Address: contact.address,
      xmtpAddress: await lookupXmtpBinding(args.storage, tag),
    }
  }
  throw new Error(
    `Recipient "${tag}" not found: no contact-store entry with an L2 address ` +
      `(handshake first) and no Registry record (status: notFound).`,
  )
}
