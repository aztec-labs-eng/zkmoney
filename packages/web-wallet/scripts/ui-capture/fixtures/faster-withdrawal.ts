import * as actual from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import { fixtureState } from "./control"
import { CAPTURE_ETH_OFFER, CAPTURE_OFFER } from "./faster-offer"
export * from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
export const useFasterWithdrawal: typeof actual.useFasterWithdrawal = (session, opts) => {
  const fixture = fixtureState() !== null
  const live = actual.useFasterWithdrawal(session, fixture ? { ...opts, active: false } : opts)
  // Another bridge's offer is wrapped ether's, whose tip is in wei.
  const offer = opts.offers ? CAPTURE_ETH_OFFER : CAPTURE_OFFER
  return fixture && opts.active ? { offer, current: true, loading: false } : live
}
