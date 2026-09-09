/** Per-interface call shapes for SIPABroadcaster; see ./oxideToken.ts for the pattern. */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { SIPABroadcasterContract } from "@obsidion/contracts"
import { fetchSipaNotes, type SipaNote } from "../sipaClaim.js"

export interface SipaBroadcasterAdapter {
  getSipaNotes(broadcaster: SIPABroadcasterContract, recipient: AztecAddress): Promise<SipaNote[]>
}

export const SIPA_BROADCASTER_ADAPTERS: Readonly<Record<string, SipaBroadcasterAdapter>> = {
  "sipa-broadcaster-v1": { getSipaNotes: fetchSipaNotes },
}

export function sipaBroadcasterAdapter(interfaceId: string): SipaBroadcasterAdapter {
  const adapter = SIPA_BROADCASTER_ADAPTERS[interfaceId]
  if (!adapter) throw new Error(`no SIPABroadcaster adapter for interface ${interfaceId}`)
  return adapter
}
