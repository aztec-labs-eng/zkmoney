import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { VaultView } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

const DELAY = "a few minutes"

/** Adds funds: one private L2 transfer from the user's balance to the card vault. */
export function FundPanel({
  flow,
  vault,
  decimals,
  onClose,
}: {
  flow: CardFlow
  vault: VaultView | undefined
  decimals: number
  onClose: () => void
}) {
  const ui = useStore(flow.state)
  const [amount, setAmount] = useState("")
  const busy = ui.busy === "fund"
  return (
    <div className={styles.stack} data-testid="card-fund">
      <PanelHeader title={copy.fund.title} onBack={onClose} />
      <p className={styles.muted}>
        {copy.fund.from}: {copy.fund.fromName} → {copy.fund.to}: {copy.fund.toName}
        {vault ? ` (${usdAtomicFloor(BigInt(vault.finalBalance), decimals)})` : ""}
      </p>
      <TextField
        label={copy.fund.amount}
        inputMode="decimal"
        value={amount}
        onChange={setAmount}
        trailing={<span>{copy.fund.currency}</span>}
      />
      <p className={styles.muted}>{fmt(copy.fund.note, { delay: DELAY })}</p>
      {ui.done === "funded" && <p>{copy.fund.sent}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={fmt(copy.fund.submit, { amount: amount ? `$${amount}` : "" }).trim()}
        isLoading={busy}
        isDisabled={!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0}
        onClick={() => void flow.fund(amount)}
        testId="card-fund-submit"
      />
    </div>
  )
}
