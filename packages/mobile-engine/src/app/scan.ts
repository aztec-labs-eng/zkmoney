import { WalletError } from "@obsidion/core/errors"
import { scanPayload } from "@obsidion/wallet-features/flows/scan/scanPayload"
import type { ScanErrorCode } from "@obsidion/wallet-features/scan/scanHandoff"
import type { ScanProblem, ScanReading } from "../protocol"

const PROBLEM: Record<ScanErrorCode, ScanProblem> = {
  empty: "empty",
  ownCode: "ownCode",
  connectInvalid: "badConnect",
  connectLinkInvalid: "badConnect",
  payLinkInvalid: "badPay",
  ownTag: "ownTag",
  addressInvalid: "badAddress",
  ownAddress: "ownAddress",
  addressUnsaved: "notContact",
  unsupported: "unsupported",
  // The web scanner's own states, which the reader never returns.
  unreadable: "unsupported",
  locked: "unsupported",
  closed: "unsupported",
}

/** The web wallet's scan reader, its route read back as a reading the app routes. */
export async function readScan(
  text: string,
  identity: Parameters<typeof scanPayload>[1],
): Promise<ScanReading> {
  const result = await scanPayload(text, identity)
  if (result.kind === "error") return { kind: "error", reason: PROBLEM[result.code] }
  const { to, state } = result.destination
  if (state) return { kind: "searchTag", tag: state.searchTag }
  const [path = "", fragment = ""] = to.split("#")
  const [, page, id = ""] = path.split("/")
  switch (page) {
    case "connect":
      return { kind: "connect", packet: fragment }
    case "pay":
      return { kind: "pay", tag: id, ...(fragment && { fragment }) }
    case "link":
      return { kind: "paylink", fragment }
    case "request":
      return { kind: "request", fragment }
    case "contacts":
      return { kind: "contact", id: decodeURIComponent(id) }
  }
  throw new WalletError("invariant", `the scan reader routed to ${to}`)
}
