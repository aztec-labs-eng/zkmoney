import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents } from "@obsidion/wallet-features/card/cardFormat"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { AmountSheet } from "../AmountSheet/AmountSheet"
import { useCard } from "../CardContext"

/** The balance in base units has 18 decimals, so 10^16 base units are one cent. */
const BASE_UNITS_PER_CENT = 10n ** 16n

/** Add funds: one token transfer from the user's own balance to the Vault. */
export function FundSheet({ onClose }: { onClose: () => void }) {
  const { controller } = useCard()
  const balance = useStore(useSession().balances.view).main?.atomic ?? 0n
  const limit = balance / BASE_UNITS_PER_CENT
  return (
    <AmountSheet
      title={copy.fundSheet.title}
      action="fund"
      limit={limit}
      limitLine={fmt(copy.fundSheet.available, { amount: formatCents(limit) })}
      confirmLabel={(amount) => fmt(copy.fundSheet.confirm, { amount })}
      doneText={copy.fundSheet.done}
      confirm={(cents) => controller.fund(cents)}
      onClose={onClose}
    />
  )
}
