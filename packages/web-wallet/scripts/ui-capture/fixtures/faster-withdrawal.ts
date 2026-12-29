import * as actual from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import { fixtureState } from "./control"
import { CAPTURE_OFFER as OFFER } from "./faster-offer"
export * from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
export const useFasterWithdrawal: typeof actual.useFasterWithdrawal = (session, opts) => {
  const fixture = fixtureState() !== null
  const live = actual.useFasterWithdrawal(session, fixture ? { ...opts, active: false } : opts)
  // The standard ETA rides beside the offer, as a live quote's does.
  const eta = { standardSeconds: OFFER.standardEtaSeconds }
  return fixture && opts.active ? { offer: OFFER, eta, current: true, loading: false } : live
}
