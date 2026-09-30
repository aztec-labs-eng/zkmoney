/**
 * The Earn page over the port. `useEarnService()` decides what renders: null means no rail is
 * wired for this network and the page is one sentence; otherwise every figure and row comes
 * through `useEarn()` and Home is `useBalance().walletBalance` verbatim. Card order follows the
 * Figma: balance, history once anything has moved, the calculator, and the preview until the
 * first move. The mock rail's controls sit last, only where the flag ships them.
 */
import { useEffect, useState } from "react"
import {
  useBalance,
  useEarn,
  useEarnPreferences,
  useEarnService,
  type EarnPreferences,
  type EarnService,
} from "@obsidion/front-core"
import { earnMockRailEnabled } from "../../config/features"
import { fireEvent } from "../../lib/analytics"
import { EarnBalanceCard } from "./EarnBalanceCard"
import { EarnHistoryCard } from "./EarnHistoryCard"
import { EarnMockPanel, isMockEarnService } from "./EarnMockPanel"
import { EarnPreviewCard } from "./EarnPreviewCard"
import { AddFundsSheet, WithdrawSheet } from "./EarnSheets"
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
  const { preferences, setPreferences } = useEarnPreferences()
  const [sheet, setSheet] = useState<null | "add" | "withdraw">(null)
  const [calculatorStart, setCalculatorStart] = useState(1000)
  const { capabilities } = service
  const funded = summary.funded
  // Nothing has ever moved: the preview stands where history will.
  const untouched = hydrated && !funded && moves.length === 0
  const mock = earnMockRailEnabled && isMockEarnService(service) ? service : null

  const onPreference = (patch: Partial<EarnPreferences>) => void setPreferences(patch)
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
        preferences={preferences}
        onPreference={onPreference}
        onAdd={() => setSheet("add")}
        onWithdraw={() => setSheet("withdraw")}
        onCheckAgain={onCheckAgain}
      />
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
        centsEnabled={capabilities.centsSweep}
        includeCents={preferences.includeCents}
        onIncludeCents={(on) => onPreference({ includeCents: on })}
      />
      {untouched && <EarnPreviewCard amount={calculatorStart} apy={summary.apy} />}
      {sheet === "add" && (
        <AddFundsSheet
          service={service}
          summary={summary}
          capabilities={capabilities}
          walletBalance={walletBalance}
          balanceKnown={balanceKnown}
          preferences={preferences}
          onPreference={onPreference}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "withdraw" && (
        <WithdrawSheet
          service={service}
          summary={summary}
          walletBalance={walletBalance}
          onClose={() => setSheet(null)}
        />
      )}
      {mock && <EarnMockPanel service={mock} />}
    </>
  )
}
