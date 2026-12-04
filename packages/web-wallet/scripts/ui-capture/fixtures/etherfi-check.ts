import * as actual from "@obsidion/wallet-features/flows/withdraw/useEtherfiAddressVerdict"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/withdraw/useEtherfiAddressVerdict"
// ether.fi's factories live on public mainnet and Optimism RPCs; no capture address is a Cash account.
export const useEtherfiAddressVerdict: typeof actual.useEtherfiAddressVerdict = (
  session,
  address,
  waitMs,
) => {
  const fixture = fixtureState() !== null
  const live = actual.useEtherfiAddressVerdict(session, fixture ? null : address, waitMs)
  if (!fixture) return live
  return address ? { ...live, kind: "rejected" } : { ...live, kind: "idle" }
}
