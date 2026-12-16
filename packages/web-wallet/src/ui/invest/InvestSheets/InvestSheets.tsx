import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { InvestLineFigures } from "@obsidion/front-core"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { investDepositCoin } from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { InvestDepositSheet } from "../../deposit/InvestDepositSheet/InvestDepositSheet"
import { InvestWithdrawSheet } from "../InvestWithdrawSheet/InvestWithdrawSheet"

/** Where a deposit goes while the account is not ready for one: the page that says what it waits on. */
const DEPOSIT_PATH = "/deposit"

/** Which sheet is open, by the asset's id. */
export interface InvestSheetsState {
  depositing?: string
  withdrawing?: string
}

/**
 * An investing asset's Deposit and Withdraw, behind the action guard: each is unset while the
 * asset takes none, as a delisted asset takes no deposit and one not held no withdrawal.
 */
export function useInvestActions(openMigrationDialog: () => void) {
  const navigate = useNavigate()
  const session = useSession()
  const { page } = session
  const state = useActionState(session, page.demo.active())
  const guard = useScreenFlow({ state, page, openMigrationDialog }, openActionGuard).press
  const tokens = useDepositTokens(session)
  const [sheets, setSheets] = useState<InvestSheetsState>({})
  // An account still claiming its name, or one that owes its registration, deposits on the page
  // that carries that step.
  const settled = state.named && !state.claimPending && !state.depositOwed
  return {
    sheets,
    close: () => setSheets({}),
    deposit: (line: InvestLineFigures | undefined) =>
      line && !line.delisted && tokens && investDepositCoin(tokens, line.asset)
        ? () =>
            guard("deposit", () =>
              settled ? setSheets({ depositing: line.asset.id }) : navigate(DEPOSIT_PATH),
            )
        : undefined,
    withdraw: (line: InvestLineFigures | undefined) =>
      line?.units
        ? () => guard("withdraw", () => setSheets({ withdrawing: line.asset.id }))
        : undefined,
  }
}

/** The deposit or withdrawal sheet `useInvestActions` opened, over its asset's line as it reads now. */
export function InvestSheets({
  sheets,
  onClose,
}: {
  sheets: InvestSheetsState
  onClose: () => void
}) {
  const session = useSession()
  const invest = useInvest(session)
  const tokens = useDepositTokens(session)
  const depositing = invest.lines.find((line) => line.asset.id === sheets.depositing)
  const coin = depositing && tokens && investDepositCoin(tokens, depositing.asset)
  // The line as it reads now: the sheet's balance follows the account's.
  const withdrawn = invest.lines.find((line) => line.asset.id === sheets.withdrawing)
  return (
    <>
      {depositing && coin && (
        <InvestDepositSheet asset={depositing.asset} coin={coin} onClose={onClose} />
      )}
      {withdrawn && <InvestWithdrawSheet line={withdrawn} onClose={onClose} />}
    </>
  )
}
