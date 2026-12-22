import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { InvestLineFigures } from "@obsidion/front-core"
import { useActionState } from "@obsidion/wallet-features/flows/useActionGate"
import { openActionGuard } from "@obsidion/wallet-features/flows/actionGuard"
import { useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { investDepositCoin } from "@obsidion/wallet-features/flows/deposit/investDeposit"
import { selectInvestActions } from "@obsidion/wallet-features/flows/invest/investActions"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { InvestDepositSheet } from "../../deposit/InvestDepositSheet/InvestDepositSheet"
import { InvestWithdrawSheet } from "../InvestWithdrawSheet/InvestWithdrawSheet"

const DEPOSIT_PATH = "/deposit"

export interface InvestSheetsState {
  depositing?: string
  withdrawing?: string
}

export function useInvestActions(openMigrationDialog: () => void) {
  const navigate = useNavigate()
  const session = useSession()
  const { page } = session
  const state = useActionState(session, page.demo.active())
  const guard = useScreenFlow({ state, page, openMigrationDialog }, openActionGuard).press
  const tokens = useDepositTokens(session)
  const [sheets, setSheets] = useState<InvestSheetsState>({})
  return {
    sheets,
    close: () => setSheets({}),
    deposit: (line: InvestLineFigures | undefined) => {
      const to = selectInvestActions(line, tokens, state).deposit
      return line && to
        ? () =>
            guard("deposit", () =>
              to === "sheet" ? setSheets({ depositing: line.asset.id }) : navigate(DEPOSIT_PATH),
            )
        : undefined
    },
    withdraw: (line: InvestLineFigures | undefined) =>
      line && selectInvestActions(line, tokens, state).withdraw
        ? () => guard("withdraw", () => setSheets({ withdrawing: line.asset.id }))
        : undefined,
  }
}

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
