/** Savings detail page over the shared position and transfer port. */
import { useEffect, useState } from "react"
import { useBalance, useEarn, useEarnService, type EarnService } from "@obsidion/front-core"
import { earnMockRailEnabled } from "../../config/features"
import { fireEvent } from "../../lib/analytics"
import { EarnBalanceCard } from "./EarnBalanceCard"
import { EarnHistoryCard } from "./EarnHistoryCard"
import { EarnMockPanel, isMockEarnService } from "./EarnMockPanel"
import { EarnPreviewCard } from "./EarnPreviewCard"
import { EarnStreak } from "./EarnStreak"
import { MoveFundsSheet } from "./EarnSheets"
import { EarnUnavailableCard } from "./EarnUnavailableCard"
import { EarningsCalculator } from "./EarningsCalculator"
import "./earn.css"

export function EarnScreen() {
  const service = useEarnService()
  useEffect(() => {
    fireEvent("earn_opened")
  }, [])
  return (
    <div className="ww-earn">
      {service ? <EarnPage service={service} /> : <EarnUnavailableCard />}
    </div>
  )
}

/**
 * The mock's delayed clocks and phase times run on its speed; the real rail's are the port's
 * defaults. Read per render so a speed change from the panel reaches the next summary.
 */
function viewOptionsFor(service: EarnService): Parameters<typeof useEarn>[0] {
  return isMockEarnService(service) ? service.viewOptions() : undefined
}

function EarnPage({ service }: { service: EarnService }) {
  const viewOptions = viewOptionsFor(service)
  const { snapshot, moves, hydrated, summary, now } = useEarn(viewOptions)
  const { walletBalance, balanceKnown } = useBalance()
  const [sheet, setSheet] = useState(false)
  const [calculatorStart, setCalculatorStart] = useState(1000)
  const { capabilities } = service
  const funded = summary.funded
  // Nothing has ever moved: the preview stands where history will.
  const untouched = hydrated && !funded && moves.length === 0
  const streak = <EarnStreak summary={summary} hydrated={hydrated} />
  const mock = earnMockRailEnabled && isMockEarnService(service) ? service : null

  // A re-poll of one move; the record carries the outcome, as the withdrawal tracker's retry does.
  const onCheckAgain = (moveId: string) => void service.checkAgain(moveId)

  return (
    <>
      <EarnBalanceCard
        summary={summary}
        capabilities={capabilities}
        health={snapshot.health}
        hydrated={hydrated}
        walletBalance={walletBalance}
        balanceKnown={balanceKnown}
        onMove={() => setSheet(true)}
        onCheckAgain={onCheckAgain}
      />
      {!untouched && streak}
      {(funded || moves.length > 0) && (
        <EarnHistoryCard
          moves={moves}
          health={snapshot.health}
          now={now}
          onCheckAgain={onCheckAgain}
          viewOptions={viewOptions}
        />
      )}
      <EarningsCalculator
        start={calculatorStart}
        onStartChange={setCalculatorStart}
        apy={summary.apy}
      />
      {untouched && (
        <EarnPreviewCard amount={calculatorStart} apy={summary.apy}>
          {streak}
        </EarnPreviewCard>
      )}
      {sheet && (
        <MoveFundsSheet
          service={service}
          summary={summary}
          walletBalance={walletBalance}
          balanceKnown={balanceKnown}
          initialSource={funded ? "savings" : "account"}
          onClose={() => setSheet(false)}
        />
      )}
      {mock && <EarnMockPanel service={mock} />}
    </>
  )
}
