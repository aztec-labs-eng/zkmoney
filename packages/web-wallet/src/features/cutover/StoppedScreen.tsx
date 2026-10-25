/** S1, the upgrade left during proving (Figma 401:1947 / 409:38283). */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { stoppedCopy as copy } from "./cutoverCopy"
import {
  Badge,
  BalanceCard,
  CutoverPage,
  Fact,
  Lead,
  TextButton,
  Title,
  type CutoverAccount,
} from "./parts"
import type { MaintenanceBalances } from "./MaintenanceScreen"

export function StoppedScreen({
  account,
  balances,
  onStartAgain,
  onWithdraw,
}: {
  account: CutoverAccount
  balances: MaintenanceBalances
  onStartAgain: () => void
  onWithdraw: () => void
}) {
  return (
    <CutoverPage account={account} testId="cutover-stopped" center>
      <div className="ww-cutover__intro">
        <Badge icon="refresh" />
        <Title>{copy.title}</Title>
        <Lead>{copy.body}</Lead>
      </div>
      <BalanceCard
        label={copy.balance}
        total={balances.total}
        spendable={balances.spendable}
        savings={balances.savings}
      />
      <div className="ww-cutover__card ww-cutover__facts">
        {copy.facts.map((fact) => (
          <Fact key={fact}>{fact}</Fact>
        ))}
      </div>
      <div className="ww-cutover__actions">
        <PrimaryGradientButton
          title={copy.again}
          testId="cutover-start-again"
          onClick={onStartAgain}
        />
        <TextButton onClick={onWithdraw}>{copy.withdraw}</TextButton>
      </div>
    </CutoverPage>
  )
}
