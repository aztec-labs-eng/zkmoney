import * as actual from "../../../src/features/paylink/paylinkExit"
import { decodeLink } from "../../../src/features/paylink/sponsoredPaylink"
import { fixtureState, pause } from "./control"
import { captureWithdrawal } from "./withdraw"
export * from "../../../src/features/paylink/paylinkExit"
export const linkVoucherUses: typeof actual.linkVoucherUses = async (...args) => {
  const state = fixtureState()
  if (!state) return actual.linkVoucherUses(...args)
  if (state === "loading") return new Promise(() => {})
  await pause()
  return state === "no-voucher" ? 0 : 1
}
export const cashOutLink: typeof actual.cashOutLink = async (...args) => {
  if (!fixtureState()) return actual.cashOutLink(...args)
  const [deps, fragment, recipient, stage] = args
  const verdict = await deps.screener.screen(recipient)
  if (!verdict.compliant) throw new Error("This address cannot receive withdrawals")
  const identity = actual.linkWithdrawalIdentity(fragment)
  return captureWithdrawal(recipient, decodeLink(fragment).amount, stage, { source: "paylink", paylinkId: identity.id, paylinkInitHash: identity.initHash }, false)
}
