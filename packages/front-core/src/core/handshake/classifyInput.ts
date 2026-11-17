import { decodeLinkFragment, decodePaylinkInline, LinkKind } from "@obsidion/sdk"
import { bestEffortSync } from "@obsidion/core/errors"
import { isPaymentContactEntry, type Contact } from "../../engine/contacts"
import { normalizeTag } from "../../utils/normalizeTag"
import { decodeRequestInline } from "../paymentRequest/requestInlineCodec"
import { parseConnectLink, parsePayLink, parseUserTagFromQRPayload } from "./connectLink"

/** Why a pasted, scanned or tapped text opens nothing. */
export type InputRefusal =
  | "empty"
  /** The account's own connect link. */
  | "ownConnect"
  | "ownTag"
  | "ownAddress"
  /** A connect link whose packet does not decode or verify. */
  | "invalidConnect"
  /** A connect path without a complete packet. */
  | "incompleteConnect"
  /** A pay link with a bad tag or a fragment that is not a request, or a pay path cut short. */
  | "invalidPay"
  /** Text that starts as an address but is not one. */
  | "invalidAddress"
  /** An address that no saved contact holds. */
  | "unknownAddress"
  | "unsupported"

/**
 * What a pasted, scanned or tapped text opens. A paylink's fragment is a bearer secret: whoever
 * holds it can claim the funds, so nothing logs a destination or the text it came from.
 */
export type InputDestination<C extends Contact = Contact> =
  | { kind: "paylink"; fragment: string }
  | { kind: "request"; fragment: string }
  /** A payee's pay page, with the request it carries. */
  | { kind: "pay"; tag: string; fragment?: string }
  | { kind: "connect"; packet: string }
  | { kind: "contact"; contact: C }
  /** A tag no saved contact holds, to look up. */
  | { kind: "search"; tag: string }
  | { kind: "error"; reason: InputRefusal }

/** A connect link's check: it decodes and verifies, it is the account's own, or it is invalid. */
export type PreviewConnect = (
  payload: string,
) => Promise<{ kind: "confirm" } | { kind: "self-scan" } | { kind: "error" }>

/** `C` is the caller's own contact type, which a `contact` destination hands back. */
export interface ClassifyInputDeps<C extends Contact = Contact> {
  ownTag?: string
  ownL2Address?: string
  contacts: readonly C[]
  /** Without it, a well-formed connect link classifies unchecked, and its screen checks it. */
  previewConnect?: PreviewConnect
}

/**
 * The one rule for text the user pastes, scans or taps: a full link on any host (`/link`, `/p`,
 * `/claim`, `/request`, `/r`, `/pay/<tag>`, `/connect`), a bare fragment, a short link's seed, an
 * @tag or an address. Junk never opens anything.
 */
export async function classifyInput<C extends Contact>(
  text: string,
  deps: ClassifyInputDeps<C>,
): Promise<InputDestination<C>> {
  const payload = text.trim()
  const error = (reason: InputRefusal): InputDestination<C> => ({ kind: "error", reason })
  if (!payload) return error("empty")

  const packet = parseConnectLink(payload)
  if (packet) {
    const preview = await deps.previewConnect?.(payload)
    if (preview?.kind === "self-scan") return error("ownConnect")
    if (preview?.kind === "error") return error("invalidConnect")
    return { kind: "connect", packet }
  }
  if (/(?:^|\/)connect(?:[/#?]|$)/i.test(payload)) return error("incompleteConnect")

  // A pay link, or the tag host that redirects to one, opens the pay page, which hands off to Send.
  const hostTag = /^https?:\/\//i.test(payload) ? parseUserTagFromQRPayload(payload) : null
  const pay = parsePayLink(payload) ?? (hostTag ? { tag: hostTag } : null)
  if (pay) {
    const tag = normalizeTag(pay.tag)
    if (!tag || (pay.fragment && !decodesAsRequest(pay.fragment))) return error("invalidPay")
    if (deps.ownTag && tag === normalizeTag(deps.ownTag)) return error("ownTag")
    return { kind: "pay", tag, ...(pay.fragment ? { fragment: pay.fragment } : {}) }
  }
  if (/zk\.money\/pay(?:[/#?]|$)/i.test(payload)) return error("invalidPay")

  const contacts = deps.contacts.filter(isPaymentContactEntry)
  const link = linkDestination(payload)
  if (link) return link

  if (/^0x/i.test(payload)) {
    if (!/^0x(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(payload)) return error("invalidAddress")
    if (deps.ownL2Address?.toLowerCase() === payload.toLowerCase()) return error("ownAddress")
    const contact = contacts.find((entry) => entry.address.toLowerCase() === payload.toLowerCase())
    return contact ? { kind: "contact", contact } : error("unknownAddress")
  }

  const tag = normalizeTag(parseUserTagFromQRPayload(payload) ?? payload)
  if (!tag) return error("unsupported")
  if (deps.ownTag && tag === normalizeTag(deps.ownTag)) return error("ownTag")
  const contact = contacts.find((entry) => entry.tag === tag)
  return contact ? { kind: "contact", contact } : { kind: "search", tag }
}

/**
 * A paylink or request in a full URL from any host, or a bare fragment; null when the text decodes
 * as neither, so a stray paste never opens a link.
 */
function linkDestination(
  text: string,
): Extract<InputDestination, { kind: "paylink" | "request" }> | null {
  const fragment = text.includes("#") ? text.slice(text.indexOf("#") + 1) : text
  if (!fragment) return null
  const short = decodeLinkFragment(fragment)
  if (short) return { kind: short.kind === LinkKind.Paylink ? "paylink" : "request", fragment }
  // A paste that is not a paylink may be a request.
  const paylink = bestEffortSync(() => {
    decodePaylinkInline(fragment)
    return true
  }, false)
  if (paylink) return { kind: "paylink", fragment }
  return decodesAsRequest(fragment) ? { kind: "request", fragment } : null
}

function decodesAsRequest(fragment: string): boolean {
  try {
    decodeRequestInline(fragment)
    return true
  } catch {
    return false
  }
}
