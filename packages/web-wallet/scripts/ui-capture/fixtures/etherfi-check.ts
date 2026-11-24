import * as actual from "../../../src/session/useEtherfiAddressVerdict"
import { fixtureState } from "./control"
export * from "../../../src/session/useEtherfiAddressVerdict"
// ether.fi's factories live on public mainnet and Optimism RPCs; only this capture address reads as
// a Cash account.
export const CAPTURE_ETHERFI_ADDRESS = "0x7b3e9c41ad02f8b5c6e1d7a9f04c3b8e2a61d9f0"

export const useEtherfiAddressVerdict: typeof actual.useEtherfiAddressVerdict = (
  address,
  waitMs,
) => {
  const fixture = fixtureState() !== null
  const live = actual.useEtherfiAddressVerdict(fixture ? null : address, waitMs)
  if (!fixture) return live
  if (!address) return { ...live, kind: "idle" }
  return {
    ...live,
    kind: address.toLowerCase() === CAPTURE_ETHERFI_ADDRESS ? "account" : "rejected",
  }
}
