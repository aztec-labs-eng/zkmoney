import {
  decodeInline,
  decodeRequestInline,
  isPaymentContactEntry,
  navigateIdFor,
  normalizeTag,
  parseConnectLink,
  parsePayLink,
  parseUserTagFromQRPayload,
  type Contact,
} from "@obsidion/front-core"
import { previewConnect } from "@obsidion/wallet-features/engine/contacts/connectReceive"
import { pastedLinkRoute } from "@obsidion/wallet-features/engine/paylink/pastedLink"
import type { ScanErrorCode, ScanResult } from "@obsidion/wallet-features/scan/scanHandoff"

interface ScanIdentity {
  ownTag?: string
  ownL2Address?: string
  contacts: readonly Contact[]
}

/** Camera and manual paste share this route adapter; destination screens own confirmation. */
export async function scanPayload(text: string, identity: ScanIdentity): Promise<ScanResult> {
  const payload = text.trim()
  const error = (code: ScanErrorCode): ScanResult => ({ kind: "error", code })
  const route = (to: string, state?: { searchTag: string }): ScanResult => ({
    kind: "destination",
    destination: { to, ...(state ? { state } : {}) },
  })
  if (!payload) return error("empty")

  const packet = parseConnectLink(payload)
  if (packet) {
    const preview = await previewConnect(payload, { decodeInline, ...identity })
    if (preview.kind === "self-scan") return error("ownCode")
    if (preview.kind === "error") return error("connectInvalid")
    return route(`/connect#${packet}`)
  }
  if (/(?:^|\/)connect(?:[/#?]|$)/i.test(payload)) {
    return error("connectLinkInvalid")
  }

  // A pay link, or the tag host that redirects to one, opens the pay page, which hands off to Send.
  const hostTag = /^https?:\/\//i.test(payload) ? parseUserTagFromQRPayload(payload) : null
  const pay = parsePayLink(payload) ?? (hostTag ? { tag: hostTag } : null)
  if (pay) {
    const tag = normalizeTag(pay.tag)
    if (!tag || (pay.fragment && !decodesAsRequest(pay.fragment))) {
      return error("payLinkInvalid")
    }
    if (identity.ownTag && tag === normalizeTag(identity.ownTag)) {
      return error("ownTag")
    }
    return route(`/pay/${tag}${pay.fragment ? `#${pay.fragment}` : ""}`)
  }
  if (/zk\.money\/pay(?:[/#?]|$)/i.test(payload)) {
    return error("payLinkInvalid")
  }

  const contacts = identity.contacts.filter(isPaymentContactEntry)
  const link = pastedLinkRoute(payload)
  if (link) return route(link)

  if (/^0x/i.test(payload)) {
    if (!/^0x(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(payload)) {
      return error("addressInvalid")
    }
    if (identity.ownL2Address?.toLowerCase() === payload.toLowerCase()) return error("ownAddress")
    const contact = contacts.find((entry) => entry.address.toLowerCase() === payload.toLowerCase())
    return contact
      ? route(`/contacts/${encodeURIComponent(navigateIdFor(contact))}`)
      : error("addressUnsaved")
  }

  const tag = normalizeTag(parseUserTagFromQRPayload(payload) ?? payload)
  if (!tag) return error("unsupported")
  if (identity.ownTag && tag === normalizeTag(identity.ownTag)) return error("ownTag")
  const contact = contacts.find((entry) => entry.tag === tag)
  return contact
    ? route(`/contacts/${encodeURIComponent(navigateIdFor(contact))}`)
    : route("/contacts", { searchTag: tag })
}

function decodesAsRequest(fragment: string): boolean {
  try {
    decodeRequestInline(fragment)
    return true
  } catch {
    return false
  }
}
