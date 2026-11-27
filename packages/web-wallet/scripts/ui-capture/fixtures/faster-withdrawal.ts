import * as actual from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
import { fixtureState } from "./control"
import { CAPTURE_OFFER as OFFER } from "./faster-offer"
export * from "@obsidion/wallet-features/flows/withdraw/useFasterWithdrawal"
export const useFasterWithdrawal: typeof actual.useFasterWithdrawal = (session, opts) => {
  const fixture = fixtureState() !== null
  const live = actual.useFasterWithdrawal(session, fixture ? { ...opts, active: false } : opts)
  return fixture && opts.active ? { offer: OFFER, current: true, loading: false } : live
}
