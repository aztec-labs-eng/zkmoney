import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { fmt } from "@obsidion/wallet-features/fmt"
import { sheets } from "@obsidion/wallet-features/card/card.copy"
import { usdUnits } from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Modal } from "../../parts/Modal"
import { parseCardAmount } from "../amount"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/** Moves funds from the account's balance into the card's Vault: one private transaction. */
export function AddFundsSheet({
  card,
  vault,
  last4,
  onClose,
}: {
  card: CardPart
  vault: string
  last4: string
  onClose: () => void
}) {
  const [text, setText] = useState("")
  const action = useCardAction()
  const balanceState = useStore(card.balance)
  const balance = balanceState.status === "ready" ? balanceState.value : undefined
  const amount = parseCardAmount(text)
  const over = amount !== undefined && balance !== undefined && amount > balance
  const quick = (share: bigint) =>
    balance !== undefined && setText(usdUnits((balance * share) / 100n).replace(/[$,]/g, ""))
  return (
    <Modal title={sheets.addFundsTitle} onClose={onClose}>
      <div className={styles.sheet}>
        <div className={styles.lines}>
          <div className={styles.line}>
            <span>{sheets.from}</span>
            <span>{sheets.balance}</span>
          </div>
          <div className={styles.line}>
            <span>{sheets.to}</span>
            <span>{fmt(sheets.vault, { last4 })}</span>
          </div>
        </div>
        <TextField
          label={sheets.amount}
          value={text}
          onChange={setText}
          inputMode="decimal"
          error={over ? sheets.over : undefined}
        />
        {balance !== undefined && (
          <span className={styles.muted}>
            {fmt(sheets.available, { amount: usdUnits(balance) })}
          </span>
        )}
        <div className={styles.quick}>
          <button type="button" className="zkm-btn-reset" onClick={() => quick(25n)}>
            {sheets.quarter}
          </button>
          <button type="button" className="zkm-btn-reset" onClick={() => quick(50n)}>
            {sheets.half}
          </button>
          <button type="button" className="zkm-btn-reset" onClick={() => quick(100n)}>
            {sheets.max}
          </button>
        </div>
        <span className={styles.muted}>{sheets.addNote}</span>
        {action.error && <span className={styles.error}>{action.error}</span>}
        <PrimaryGradientButton
          title={
            amount === undefined
              ? sheets.addFundsTitle
              : fmt(sheets.addButton, { amount: usdUnits(amount) })
          }
          isDisabled={amount === undefined || over}
          isLoading={action.busy}
          testId="card-add-funds-confirm"
          onClick={() =>
            amount !== undefined &&
            void action.run(async () => {
              await card.commands.addFunds(vault, amount)
              onClose()
            })
          }
        />
      </div>
    </Modal>
  )
}
