import { decodeLinkFragment, decodePaylinkInline, LinkKind } from "@obsidion/sdk"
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
import { bestEffortSync } from "@obsidion/core/errors"
import { previewConnect } from "../contacts/connectReceive"

/**
 * In-app route for pasted link text — a full URL from any host (`…/claim#…`, `…/request#…`,
 * `…/link#…`, `…/p#…`, `…/pay/<tag>#…`) or a bare fragment. Paylinks route to `/link`, payment
 * requests to `/request`; null when the text decodes as neither, so a stray paste never
 * navigates. Client-side routing here is what keeps the PXE warm — pasting into the address bar
 * costs a full reload.
 */
export function pastedLinkRoute(text: string): string | null {
  const t = text.trim()
  const fragment = t.includes("#") ? t.slice(t.indexOf("#") + 1) : t
  if (!fragment) return null
  const short = decodeLinkFragment(fragment)
  if (short) return short.kind === LinkKind.Paylink ? `/link#${fragment}` : `/request#${fragment}`
  // A paste that is not a paylink may be a request.
  const paylink = bestEffortSync(() => {
    decodePaylinkInline(fragment)
    return true
  }, false)
  if (paylink) return `/link#${fragment}`
  try {
    decodeRequestInline(fragment)
    return `/request#${fragment}`
  } catch {
    return null
  }
}

interface ScanIdentity {
  ownTag?: string
  ownL2Address?: string
  contacts: readonly Contact[]
}

/** Camera and manual paste share this route adapter; destination screens own confirmation. */
export async function scanPayload(text: string, identity: ScanIdentity): Promise<ScanResult> {
  const payload = text.trim()
  const error = (message: string): ScanResult => ({ kind: "error", message })
  const route = (to: string, state?: { searchTag: string }): ScanResult => ({
    kind: "destination",
    destination: { to, ...(state ? { state } : {}) },
  })
  if (!payload) return error("Scan a wallet QR code or paste a link or @tag.")

  const packet = parseConnectLink(payload)
  if (packet) {
    const preview = await previewConnect(payload, { decodeInline, ...identity })
    if (preview.kind === "self-scan") return error("This is your own code.")
    if (preview.kind === "error") return error("This connect code is invalid. Try another code.")
    return route(`/connect#${packet}`)
  }
  if (/(?:^|\/)connect(?:[/#?]|$)/i.test(payload)) {
    return error("This connect link is invalid. Use the complete wallet connect link.")
  }

  // A pay link, or the tag host that redirects to one, opens the pay page, which hands off to Send.
  const hostTag = /^https?:\/\//i.test(payload) ? parseUserTagFromQRPayload(payload) : null
  const pay = parsePayLink(payload) ?? (hostTag ? { tag: hostTag } : null)
  if (pay) {
    const tag = normalizeTag(pay.tag)
    if (!tag || (pay.fragment && !decodesAsRequest(pay.fragment))) {
      return error("This pay link is invalid. Use the complete pay link.")
    }
    if (identity.ownTag && tag === normalizeTag(identity.ownTag)) {
      return error("This is your own @tag.")
    }
    return route(`/pay/${tag}${pay.fragment ? `#${pay.fragment}` : ""}`)
  }
  if (/zk\.money\/pay(?:[/#?]|$)/i.test(payload)) {
    return error("This pay link is invalid. Use the complete pay link.")
  }

  const contacts = identity.contacts.filter(isPaymentContactEntry)
  const link = pastedLinkRoute(payload)
  if (link) return route(link)

  if (/^0x/i.test(payload)) {
    if (!/^0x(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(payload)) {
      return error("This address is invalid. Use a wallet link or registered @tag.")
    }
    if (identity.ownL2Address?.toLowerCase() === payload.toLowerCase())
      return error("This is your own address.")
    const contact = contacts.find((entry) => entry.address.toLowerCase() === payload.toLowerCase())
    return contact
      ? route(`/contacts/${encodeURIComponent(navigateIdFor(contact))}`)
      : error("This address is not a saved contact. Scan a wallet link or registered @tag instead.")
  }

  const tag = normalizeTag(parseUserTagFromQRPayload(payload) ?? payload)
  if (!tag) return error("This code isn't supported. Use a wallet link or registered @tag.")
  if (identity.ownTag && tag === normalizeTag(identity.ownTag))
    return error("This is your own @tag.")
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
