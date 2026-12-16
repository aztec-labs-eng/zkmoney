import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import type { CardRow, CardTransaction, VaultSummary } from "@obsidion/front-core"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy, { sheets } from "@obsidion/wallet-features/card/card.copy"
import {
  cardHistory,
  cardNotice,
  cardState,
  homeView,
  isLive,
  transactionRow,
  usdUnits,
} from "@obsidion/wallet-features/card/cardView"
import type { CardData } from "@obsidion/wallet-features/flows/card/useCard"
import type { CardPart } from "@obsidion/wallet-features/flows/card/cardPart"
import { Warning } from "../../parts/Warning"
import { useCardAction } from "../useCardAction"
import { AddFundsSheet } from "./AddFundsSheet"
import { CapsSheet } from "./CapsSheet"
import { CardArt } from "./CardArt"
import { ContactForm } from "./ContactForm"
import { HolderBanner } from "./HolderBanner"
import { RepaySheet } from "./RepaySheet"
import { ReplaceSheet } from "./ReplaceSheet"
import { TransactionSheet } from "./TransactionSheet"
import { WithdrawSheet } from "./WithdrawSheet"
import styles from "./CardScreen.module.css"

type Sheet = "addFunds" | "withdraw" | "replace" | "caps" | "repay" | { tx: CardTransaction }

const INITIAL_ROWS = 5

/** The card once it spends: its funds, its actions and its purchases. */
export function CardHome({
  card,
  data,
  row,
  vault,
  summary,
}: {
  card: CardPart
  data: CardData
  row: CardRow
  vault: string
  summary: VaultSummary
}) {
  const [sheet, setSheet] = useState<Sheet>()
  const [all, setAll] = useState(false)
  const lock = useCardAction()
  const state = cardState(row, data.nowSeconds)
  const view = homeView(row, summary, data.nowSeconds)
  const notice = cardNotice(state, row, data.nowSeconds)
  const rows = (data.transactions ?? []).slice(0, all ? undefined : INITIAL_ROWS)
  const close = () => setSheet(undefined)
  const locked = state === "locked"
  return (
    <>
      <div className={styles.hero} data-testid="card-home">
        <span className={styles.title}>
          {fmt(copy.titleLine, { heading: copy.heading, last4: row.last4 })}
        </span>
        <span className={styles.figure}>
          <span className={styles.dollars} data-testid="card-available">
            {view.dollars}
          </span>
          <span className={styles.cents}>{view.cents}</span>
        </span>
        <span className={styles.held}>{view.held}</span>
        <CardArt last4={row.last4} state={state} />
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.addFunds}
            leadingIcon="plus"
            onClick={() => setSheet("addFunds")}
            testId="card-add-funds"
          />
          <PrimaryGradientButton
            buttonStyle="secondary"
            title={copy.withdraw}
            onClick={() => setSheet("withdraw")}
            testId="card-withdraw"
          />
        </div>
      </div>
      <HolderBanner card={card} vault={vault} now={data.now} />
      {notice && <Warning tone={notice.tone} title={notice.text} />}
      {summary.shortfall > 0n && (
        <Warning tone="error" title={sheets.blockShortfall}>
          <PrimaryGradientButton
            buttonStyle="secondary"
            title={sheets.repayTitle}
            onClick={() => setSheet("repay")}
            testId="card-repay"
          />
        </Warning>
      )}
      <div className={styles.group}>
        <button
          type="button"
          className={`zkm-btn-reset ${styles.row}`}
          disabled={lock.busy || !isLive(state) || state === "providerClosed"}
          onClick={() => void lock.run(() => card.commands.setLock(row, !locked))}
          data-testid="card-lock"
          aria-pressed={locked}
        >
          <Icon name="lock" size={20} />
          <span className={styles.rowText}>
            <span className={styles.rowTitle}>{locked ? copy.locked : copy.lock}</span>
            <span className={styles.rowHint}>{locked ? copy.lockedHint : copy.lockHint}</span>
          </span>
        </button>
        {lock.error && <span className={styles.error}>{lock.error}</span>}
        <button
          type="button"
          className={`zkm-btn-reset ${styles.row}`}
          onClick={() => setSheet("replace")}
          data-testid="card-replace"
        >
          <Icon name="refresh" size={20} />
          <span className={styles.rowText}>
            <span className={styles.rowTitle}>{copy.replace}</span>
            <span className={styles.rowHint}>{copy.replaceHint}</span>
          </span>
        </button>
        <button
          type="button"
          className={`zkm-btn-reset ${styles.row}`}
          onClick={() => setSheet("caps")}
          data-testid="card-caps"
        >
          <Icon name="settings" size={20} />
          <span className={styles.rowText}>
            <span className={styles.rowTitle}>{sheets.capsTitle}</span>
            <span className={styles.rowHint}>{usdUnits(summary.caps.perDay)}</span>
          </span>
        </button>
      </div>
      <div>
        <div className={styles.listHead}>
          <span>{copy.transactions}</span>
          {(data.transactions?.length ?? 0) > INITIAL_ROWS && (
            <button type="button" className="zkm-btn-reset" onClick={() => setAll(!all)}>
              {copy.viewAll}
            </button>
          )}
        </div>
        {rows.length === 0 ? (
          <span className={styles.muted}>{copy.noTransactions}</span>
        ) : (
          <div className={styles.list} data-testid="card-transactions">
            {rows.map((tx) => {
              const line = transactionRow(tx, data.now)
              return (
                <button
                  key={tx.id}
                  type="button"
                  className={`zkm-btn-reset ${styles.txn}`}
                  onClick={() => setSheet({ tx })}
                >
                  <span className={styles.rowText}>
                    <span className={styles.rowTitle}>{line.title}</span>
                    <span className={styles.rowHint}>{line.subtitle}</span>
                  </span>
                  <span className={styles.amount} data-tone={line.tone}>
                    {line.amount}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      <History cards={data.cards ?? []} />
      <ContactForm card={card} />
      {sheet === "addFunds" && (
        <AddFundsSheet card={card} vault={vault} last4={row.last4} onClose={close} />
      )}
      {sheet === "withdraw" && (
        <WithdrawSheet
          card={card}
          vault={vault}
          summary={summary}
          nowSeconds={data.nowSeconds}
          now={data.now}
          onClose={close}
        />
      )}
      {sheet === "replace" && (
        <ReplaceSheet card={card} cardRow={row} summary={summary} onClose={close} />
      )}
      {sheet === "caps" && (
        <CapsSheet card={card} vault={vault} summary={summary} now={data.now} onClose={close} />
      )}
      {sheet === "repay" && (
        <RepaySheet card={card} vault={vault} summary={summary} onClose={close} />
      )}
      {typeof sheet === "object" && (
        <TransactionSheet
          card={card}
          tx={sheet.tx}
          cardRow={data.cards?.find((c) => c.id === sheet.tx.cardId)}
          now={data.now}
          onClose={close}
        />
      )}
    </>
  )
}

/** Cancelled and replaced cards. */
function History({ cards }: { cards: readonly CardRow[] }) {
  const rows = cardHistory(cards)
  if (rows.length === 0) return null
  return (
    <div className={styles.lines} data-testid="card-history">
      <span className={styles.rowTitle}>{copy.oldCards}</span>
      {rows.map((r) => (
        <span key={r.id} className={styles.muted}>
          {r.line}
        </span>
      ))}
    </div>
  )
}
