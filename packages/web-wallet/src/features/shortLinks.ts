import { decodePaylinkInline, encodeLinkFragment, LinkKind, Network } from "@obsidion/sdk"
import { getConfig } from "../config/env"
import { zkMoneyLinkHostEnabled } from "../config/features"
import { requestLinkOrigin } from "./requests/requestLinkCreation"

/** The zk.money apex for this network, once it routes short links. */
function apex(): string | undefined {
  if (!zkMoneyLinkHostEnabled) return undefined
  return getConfig().network === Network.MAINNET ? "https://zk.money" : "https://staging.zk.money"
}

/** The URL to share for a paylink fragment: the short link when the fragment carries its seed. */
export function paylinkShareUrl(fragment: string): string {
  let seed: Uint8Array | undefined
  try {
    seed = decodePaylinkInline(fragment).seed
  } catch {
    seed = undefined
  }
  if (!seed) return `${location.origin}/link#${fragment}`
  const short = encodeLinkFragment(LinkKind.Paylink, seed)
  const host = apex()
  return host ? `${host}/p#${short}` : `${location.origin}/link#${short}`
}

export function shortRequestUrl(tag: string, seed: Uint8Array): string {
  const fragment = encodeLinkFragment(LinkKind.Request, seed)
  return `${apex() ?? requestLinkOrigin()}/pay/${encodeURIComponent(tag)}#${fragment}`
}
