/**
 * 1 · Choose, on launch (Figma 350:23847 / 409:33893), and its window variant D1 (425:2252): the
 * upgrade greyed until v6 has a proven epoch, the withdrawal open.
 */
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { chooseCopy as copy } from "./cutoverCopy"
import { BalanceCard, CutoverPage, Pills, TextButton, Title, type CutoverAccount } from "./parts"
import type { MaintenanceBalances } from "./MaintenanceScreen"

export const FEATURE_PILLS = [
  { icon: "bolt", label: copy.pills[0]! },
  { icon: "bolt", label: copy.pills[1]! },
  { icon: "arrow-up", label: copy.pills[2]! },
]

export function ChooseScreen({
  account,
  balances,
  waiting,
  until,
  onUpgrade,
  onWithdraw,
}: {
  account: CutoverAccount
  balances: MaintenanceBalances
  /** v6 has no proven epoch yet: the upgrade waits, the withdrawal is open. */
  waiting?: boolean
  /** When the network opens, "13:00 UTC", for the waiting title. */
  until?: string
  onUpgrade: () => void
  onWithdraw: () => void
}) {
  return (
    <CutoverPage
      account={account}
      testId="cutover-choose"
      footer={
        <div className="ww-cutover__actions">
          <PrimaryGradientButton
            title={copy.upgrade}
            isDisabled={waiting}
            testId="cutover-upgrade"
            onClick={onUpgrade}
          />
          <TextButton testId="cutover-withdraw" onClick={onWithdraw}>
            {copy.withdraw}
          </TextButton>
        </div>
      }
    >
      <Title>{waiting ? copy.windowTitle(until ?? "") : copy.title}</Title>
      <BalanceCard
        label={copy.balance}
        total={balances.total}
        spendable={balances.spendable}
        savings={balances.savings}
        note={waiting ? copy.windowNote : copy.note}
        stamp={waiting ? copy.waitingStamp : copy.stamp}
      />
      <Pills items={FEATURE_PILLS} />
    </CutoverPage>
  )
}
