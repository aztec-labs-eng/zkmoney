import { useState } from "react"
import { EarnBalanceCard } from "./EarnBalanceCard"
import { EarnHistoryCard } from "./EarnHistoryCard"
import { EarnPreviewCard } from "./EarnPreviewCard"
import { EarningsCalculator } from "./EarningsCalculator"
import { AddFundsSheet, WithdrawSheet } from "./EarnSheets"
import { useEarn } from "./useEarn"
import "./earn.css"

/**
 * Earn: a savings balance beside Home that compounds at the APY. The ledger is a browser-local
 * simulation; every move between Home and Earn is a row here, never a transaction.
 */
export function EarnScreen() {
  const earn = useEarn()
  const [sheet, setSheet] = useState<null | "add" | "withdraw">(null)
  const [calculatorStart, setCalculatorStart] = useState(1000)
  const funded = earn.state.entries.length > 0

  return (
    <div className="ww-earn">
      <EarnBalanceCard
        earn={earn}
        onAdd={() => setSheet("add")}
        onWithdraw={() => setSheet("withdraw")}
      />
      {funded && <EarnHistoryCard entries={earn.state.entries} />}
      <EarningsCalculator
        start={calculatorStart}
        onStartChange={setCalculatorStart}
        includeCents={earn.state.includeCents}
        onIncludeCents={earn.toggleIncludeCents}
      />
      {!funded && <EarnPreviewCard amount={calculatorStart} />}
      {sheet === "add" && <AddFundsSheet earn={earn} onClose={() => setSheet(null)} />}
      {sheet === "withdraw" && <WithdrawSheet earn={earn} onClose={() => setSheet(null)} />}
    </div>
  )
}
