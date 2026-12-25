import { WalletError } from "@obsidion/core/errors"
import * as actual from "@obsidion/wallet-features/flows/withdraw/directWithdrawal"
import { formatUnits } from "viem"
import { fixtureState } from "./control"
import { captureWithdrawal } from "./withdraw"
export * from "@obsidion/wallet-features/flows/withdraw/directWithdrawal"
export const submitDirectWithdrawal: typeof actual.submitDirectWithdrawal = async (...args) => {
  if (!fixtureState()) return actual.submitDirectWithdrawal(...args)
  const [{ screener, session }, { recipient, recipientAlias, amountAtomic }, onStage] = args
  const verdict = await screener.screen(recipient)
  if (!verdict.compliant) throw new WalletError("withdraw.addressRefused")
  const amount = formatUnits(amountAtomic, 18)
  return captureWithdrawal(session, recipient, amount, onStage, { recipientAlias })
}
