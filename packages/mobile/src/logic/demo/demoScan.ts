import type { EngineContact, ScanReading, SignedInAccount } from "@obsidion/mobile-engine/protocol"
import { typedTag } from "../contacts/contacts.ts"
import { copy } from "./demo.copy.ts"

/** The wallet's tag alphabet: no hyphen leads or trails. */
const NAME = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/

/** A typed name in its registered form, or undefined for text that can be no name. */
export function demoTag(typed: string): string | undefined {
  const tag = typedTag(typed).replace(/\.zk\.money$/, "")
  return tag.length <= 31 && NAME.test(tag) ? tag : undefined
}

/**
 * What a scanned or pasted text holds, as the demo reads it: its own links, its sample links, its
 * own name and address, a contact's address, and names. Any other link, a real wallet's included,
 * is no code the demo takes, so nothing outside the demo opens a payment in it.
 */
export function readDemoScan(
  text: string,
  account: SignedInAccount,
  contacts: readonly EngineContact[],
): ScanReading {
  const typed = text.trim()
  if (!typed) return { kind: "error", reason: "empty" }
  const sample = `${copy.linkOrigin}/sample/`
  if (typed.startsWith(sample)) {
    const [page, rest = ""] = typed.slice(sample.length).split("/")
    const [name = "", fragment] = rest.split("#")
    const tag = demoTag(name)
    // The demo holds no paylink to claim and no request link to pay: a pay link that carries a
    // request is one.
    if (page === "paylink" || page === "request" || (page === "pay" && fragment))
      return { kind: "error", reason: "unsupported" }
    if (page === "connect") return { kind: "connect", packet: "sample" }
    if (page !== "pay" || !tag) return { kind: "error", reason: "badPay" }
    if (tag === account.tag) return { kind: "error", reason: "ownTag" }
    return { kind: "pay", tag }
  }
  if (typed.startsWith(`${copy.linkOrigin}/`)) return { kind: "error", reason: "ownCode" }
  if (/^0x[0-9a-f]+$/i.test(typed)) {
    const address = typed.toLowerCase()
    if (address === account.address.toLowerCase()) return { kind: "error", reason: "ownAddress" }
    const contact = contacts.find((c) => c.address.toLowerCase() === address)
    return contact ? { kind: "contact", id: contact.tag } : { kind: "error", reason: "notContact" }
  }
  const tag = demoTag(typed)
  if (!tag) return { kind: "error", reason: "unsupported" }
  if (tag === account.tag) return { kind: "error", reason: "ownTag" }
  return contacts.some((c) => c.tag === tag)
    ? { kind: "contact", id: tag }
    : { kind: "searchTag", tag }
}
