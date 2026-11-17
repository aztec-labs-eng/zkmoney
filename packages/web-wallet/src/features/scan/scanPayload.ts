import {
  classifyInput,
  decodeInline,
  navigateIdFor,
  type Contact,
  type InputRefusal,
} from "@obsidion/front-core"
import { previewConnect } from "../contacts/connectReceive"

export type ScanDestination = { to: string; state?: { searchTag: string } }
export type ScanResult =
  | { kind: "destination"; destination: ScanDestination }
  | { kind: "error"; message: string }

interface ScanIdentity {
  ownTag?: string
  ownL2Address?: string
  contacts: readonly Contact[]
}

const REFUSALS: Record<InputRefusal, string> = {
  empty: "Scan a wallet QR code or paste a link or @tag.",
  ownConnect: "This is your own code.",
  ownTag: "This is your own @tag.",
  ownAddress: "This is your own address.",
  invalidConnect: "This connect code is invalid. Try another code.",
  incompleteConnect: "This connect link is invalid. Use the complete wallet connect link.",
  invalidPay: "This pay link is invalid. Use the complete pay link.",
  invalidAddress: "This address is invalid. Use a wallet link or registered @tag.",
  unknownAddress:
    "This address is not a saved contact. Scan a wallet link or registered @tag instead.",
  unsupported: "This code isn't supported. Use a wallet link or registered @tag.",
}

/** Camera and manual paste share this route adapter; destination screens own confirmation. */
export async function scanPayload(text: string, identity: ScanIdentity): Promise<ScanResult> {
  const route = (to: string, state?: { searchTag: string }): ScanResult => ({
    kind: "destination",
    destination: { to, ...(state ? { state } : {}) },
  })
  const destination = await classifyInput(text, {
    ...identity,
    previewConnect: (payload) => previewConnect(payload, { decodeInline, ...identity }),
  })
  switch (destination.kind) {
    case "error":
      return { kind: "error", message: REFUSALS[destination.reason] }
    case "paylink":
      return route(`/link#${destination.fragment}`)
    case "request":
      return route(`/request#${destination.fragment}`)
    case "pay":
      return route(
        `/pay/${destination.tag}${destination.fragment ? `#${destination.fragment}` : ""}`,
      )
    case "connect":
      return route(`/connect#${destination.packet}`)
    case "contact":
      return route(`/contacts/${encodeURIComponent(navigateIdFor(destination.contact))}`)
    case "search":
      return route("/contacts", { searchTag: destination.tag })
  }
}
