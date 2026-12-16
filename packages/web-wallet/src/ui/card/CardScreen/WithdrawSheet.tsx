import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { fmt } from "@obsidion/wallet-features/fmt"
import { sheets } from "@obsidion/wallet-features/card/card.copy"
import {
  exitView,
  pendingDepositLines,
  usdUnits,
  withdrawBlocks,
} from "@obsidion/wallet-features/card/cardView"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import type { VaultSummary } from "@obsidion/front-core"
import { Modal } from "../../parts/Modal"
import { parseCardAmount } from "../amount"
import { useCardAction } from "../useCardAction"
import styles from "./CardScreen.module.css"

/**
 * Takes funds out of the Vault. A fast withdrawal needs the card service's co-signature. An
 * independent one needs none: the account requests it, waits out the delay, and takes the funds.
 */
export function WithdrawSheet({
  card,
  vault,
  summary,
  nowSeconds,
  now,
  onClose,
}: {
  card: CardPart
  vault: string
  summary: VaultSummary
  nowSeconds: number
  now: number
  onClose: () => void
}) {
  const [text, setText] = useState("")
  const action = useCardAction()
  const amount = parseCardAmount(text)
  const over = amount !== undefined && amount > summary.withdrawable
  const exit = exitView(summary, nowSeconds)
  const blocks = withdrawBlocks(summary)
  const deposits = pendingDepositLines(summary.pendingDeposits, nowSeconds, now)
  return (
    <Modal title={sheets.withdrawTitle} onClose={onClose}>
      <div className={styles.sheet}>
        {exit ? (
          <>
            <div className={styles.group}>
              <span className={styles.rowTitle}>{sheets.exitWaiting}</span>
              <span className={styles.muted}>{exit.body}</span>
            </div>
            {exit.left > 0n && (
              <PrimaryGradientButton
                title={fmt(sheets.exitPayoutButton, { amount: usdUnits(exit.left) })}
                isDisabled={!exit.ready}
                isLoading={action.busy}
                testId="card-exit-payout"
                onClick={() =>
                  void action.run(async () => {
                    await card.commands.exitPayout(vault, exit.left)
                    onClose()
                  })
                }
              />
            )}
          </>
        ) : (
          <>
            <span className={styles.muted}>
              {fmt(sheets.withdrawMax, { amount: usdUnits(summary.withdrawable) })}
            </span>
            <TextField
              label={sheets.amount}
              value={text}
              onChange={setText}
              inputMode="decimal"
              error={over ? sheets.over : undefined}
            />
            <span className={styles.muted}>{sheets.withdrawFastNote}</span>
            <PrimaryGradientButton
              title={
                amount === undefined
                  ? sheets.withdrawFast
                  : fmt(sheets.withdrawButton, { amount: usdUnits(amount) })
              }
              isDisabled={amount === undefined || over}
              isLoading={action.busy}
              testId="card-withdraw-confirm"
              onClick={() =>
                amount !== undefined &&
                void action.run(async () => {
                  await card.commands.withdraw(vault, amount)
                  onClose()
                })
              }
            />
            <div className={styles.group}>
              <span className={styles.rowTitle}>{sheets.exitTitle}</span>
              <span className={styles.muted}>{sheets.exitNote}</span>
              <PrimaryGradientButton
                buttonStyle="secondary"
                title={fmt(sheets.exitButton, { amount: usdUnits(summary.final) })}
                isDisabled={summary.final === 0n}
                isLoading={action.busy}
                testId="card-exit-request"
                onClick={() =>
                  void action.run(async () => {
                    await card.commands.requestExit(vault, summary.final)
                    onClose()
                  })
                }
              />
            </div>
          </>
        )}
        {(blocks.length > 0 || deposits.length > 0) && (
          <div className={styles.lines} data-testid="card-withdraw-blocks">
            <span className={styles.rowTitle}>{sheets.whyNot}</span>
            {[...blocks, ...deposits].map((line) => (
              <span key={line} className={styles.muted}>
                {line}
              </span>
            ))}
          </div>
        )}
        {action.error && <span className={styles.error}>{action.error}</span>}
      </div>
    </Modal>
  )
}
