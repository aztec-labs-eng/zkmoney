import { InfoBox, TextLink } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents } from "@obsidion/wallet-features/card/cardFormat"
import { fmt } from "../../../lib/fmt"
import { AmountSheet } from "../AmountSheet/AmountSheet"
import { useCard } from "../CardContext"
import own from "./WithdrawSheet.copy"

/** Fast withdrawal: the card service co-signs, and the wallet sends it. */
export function WithdrawSheet({
  onClose,
  onIndependent,
}: {
  onClose: () => void
  onIndependent: () => void
}) {
  const { controller, snapshot } = useCard()
  const summary = snapshot?.summary
  const limit = summary?.availableFunds ?? 0n
  const held = summary !== undefined && summary.availableFunds < summary.balance
  return (
    <AmountSheet
      title={copy.withdrawSheet.title}
      action="withdraw"
      limit={limit}
      limitLine={fmt(copy.withdrawSheet.limit, { amount: formatCents(limit) })}
      confirmLabel={(amount) => fmt(copy.withdrawSheet.confirm, { amount })}
      doneText={copy.withdrawSheet.done}
      confirm={(cents) => controller.withdraw(cents)}
      onClose={onClose}
    >
      {held && <InfoBox>{copy.withdrawSheet.holds}</InfoBox>}
      <TextLink onClick={onIndependent}>{copy.withdrawSheet.independent}</TextLink>
      <p>{fmt(copy.withdrawSheet.independentLead, { delay: own.delay })}</p>
    </AmountSheet>
  )
}
