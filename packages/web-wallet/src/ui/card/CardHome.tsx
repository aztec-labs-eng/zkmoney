import { useState } from "react"
import { bestEffort } from "@obsidion/core/errors"
import { Icon, PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import {
  balanceView,
  cardChip,
  cardVault,
  liveCard,
  lockReason,
  timeline,
  type TimelineRow,
} from "@obsidion/wallet-features/card/cardView"
import type { CardOverview } from "@obsidion/wallet-features/flows/card/cardOverview"
import type { CardController, CardState } from "@obsidion/wallet-features/flows/card/CardController"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import type { CardDeps } from "@obsidion/wallet-features/flows/card/cardPorts"
import styles from "./card.module.css"
import {
  declineWords,
  failureWords,
  figureParts,
  money,
  shortfallNote,
  whenLabel,
} from "./cardText"
import {
  AddFundsSheet,
  CapsSheet,
  IndependentSheet,
  MoreSheet,
  ReplaceSheet,
  TransactionSheet,
  WithdrawSheet,
} from "./cardSheets"
import { TestPanel } from "./TestPanel"

export type Sheet =
  | { kind: "add" }
  | { kind: "withdraw" }
  | { kind: "independent" }
  | { kind: "caps" }
  | { kind: "replace" }
  | { kind: "more" }
  | { kind: "tx"; row: TimelineRow }

export interface CardScreenProps {
  controller: CardController
  deps: CardDeps
  config: CardConfig
  overview: CardOverview
  state: CardState
}

export function CardHome(props: CardScreenProps) {
  const { controller, overview, state, config } = props
  const [sheet, setSheet] = useState<Sheet | undefined>()
  const [note, setNote] = useState<string | undefined>()
  const card = liveCard(overview)
  const vault = cardVault(overview)
  if (!card || !vault) return null
  const busy = state.kind === "ready" ? state.busy : undefined
  const balance = balanceView(vault)
  const { dollars, cents } = figureParts(balance.availableCents)
  const chip = cardChip(card)
  const why = lockReason(card)
  const rows = timeline(overview.transactions[card.id] ?? [], overview.decisions)
  const close = () => setSheet(undefined)

  return (
    <div className={styles.page} data-testid="card-home">
      <PageHeader title={copy.title} />
      <div className={styles.hero}>
        <div className={styles.heroLabel}>
          <span>{copy.title}</span>
          <span>{card.last4 ? `•••• ${card.last4}` : ""}</span>
        </div>
        <div className={styles.figure} data-testid="card-available">
          <span>{dollars}</span>
          <span className={styles.figureCents}>{cents}</span>
        </div>
        <div className={styles.sub} data-testid="card-held">
          {copy.card.held} {money(balance.heldCents)} · {copy.card.vaultTotal}{" "}
          {money(balance.vaultTotalCents)}
        </div>
        <div className={styles.cardArt}>
          {chip === "locked" && <span className={styles.badge}>{copy.card.lockedBadge}</span>}
          <span className={styles.cardBrand}>{copy.brand}</span>
          <div>
            <div className={styles.cardDigits}>•••• {card.last4 ?? "····"}</div>
            <div className={styles.cardMeta}>
              <span>{copy.card.virtual}</span>
              <span>{copy.network}</span>
            </div>
          </div>
        </div>
        <div className={styles.buttons}>
          <PrimaryGradientButton
            title={copy.card.addFunds}
            leadingIcon="plus"
            isDisabled={busy !== undefined}
            onClick={() => setSheet({ kind: "add" })}
            testId="card-add-funds"
          />
          <PrimaryGradientButton
            title={copy.card.withdraw}
            buttonStyle="secondary"
            leadingIcon="arrow-right-up-line"
            isDisabled={busy !== undefined}
            onClick={() => setSheet({ kind: "withdraw" })}
            testId="card-withdraw"
          />
        </div>
      </div>

      {note && (
        <div className={styles.warning} role="status" data-testid="card-note">
          {note}
        </div>
      )}
      {busy && (
        <div className={styles.notice} role="status">
          {copy.working[busy]}
        </div>
      )}
      {state.kind === "ready" && state.failed !== undefined && (
        <div className={styles.error} role="alert" data-testid="card-error">
          {failureWords(state.failed)}
        </div>
      )}
      {vault.exit && (
        <button
          className={styles.notice}
          onClick={() => setSheet({ kind: "independent" })}
          data-testid="card-exit-notice"
        >
          {copy.independent.waitingTitle}
        </button>
      )}

      <div className={styles.group}>
        <Action
          icon="eye-line"
          title={copy.card.details}
          blurb={copy.card.detailsBlurb}
          onClick={() =>
            props.deps.api.secrets(card.id).then(
              () => setNote(undefined),
              (e: unknown) => setNote(failureWords(e)),
            )
          }
          testId="card-details"
        />
        <div className={styles.divider} />
        <Action
          icon="settings"
          title={copy.card.caps}
          blurb={`${copy.card.perPurchase} · ${copy.card.perDay}`}
          onClick={() => setSheet({ kind: "caps" })}
          testId="card-caps"
        />
        <div className={styles.divider} />
        <Action
          icon="lock"
          title={chip === "locked" ? copy.card.locked : copy.card.lock}
          blurb={chip === "locked" ? copy.card.lockedBlurb : copy.card.lockBlurb}
          toggle={chip === "locked"}
          disabled={busy !== undefined || (why !== undefined && why !== "user")}
          onClick={() =>
            void bestEffort(
              "unknown",
              chip === "locked" ? controller.unlock(card.id) : controller.lock(card.id),
            )
          }
          testId="card-lock"
        />
        <div className={styles.divider} />
        <Action
          icon="refresh"
          title={copy.card.replace}
          blurb={copy.card.replaceBlurb}
          onClick={() => setSheet({ kind: "replace" })}
          testId="card-replace"
        />
        <div className={styles.divider} />
        <Action
          icon="info-circle"
          title={copy.more}
          blurb={`${copy.card.cancel}, ${copy.card.pastCards}, ${copy.card.recover}`}
          onClick={() => setSheet({ kind: "more" })}
          testId="card-more"
        />
      </div>
      {why && (
        <div className={styles.warning} data-testid="card-lock-reason">
          {copy.card.lockReasons[why] ?? copy.card.lockedNotice}
          {why === "user" ? ` ${copy.card.lockedNotice}` : ""}
        </div>
      )}

      <div>
        <div className={styles.sectionHead}>
          <span>{copy.card.transactions}</span>
        </div>
        <div className={styles.group} data-testid="card-transactions">
          {rows.length === 0 && <div className={styles.rowBlurb}>{copy.card.none}</div>}
          {rows.map((row, i) => (
            <div key={row.id}>
              {i > 0 && <div className={styles.divider} />}
              <TransactionRow row={row} onOpen={() => setSheet({ kind: "tx", row })} />
            </div>
          ))}
        </div>
      </div>

      {config.fakeRainUrl && (
        <TestPanel config={config} overview={overview} controller={controller} />
      )}

      {sheet?.kind === "add" && <AddFundsSheet {...props} onClose={close} />}
      {sheet?.kind === "withdraw" && (
        <WithdrawSheet
          {...props}
          onClose={close}
          onIndependent={() => setSheet({ kind: "independent" })}
        />
      )}
      {sheet?.kind === "independent" && <IndependentSheet {...props} onClose={close} />}
      {sheet?.kind === "caps" && <CapsSheet {...props} onClose={close} />}
      {sheet?.kind === "replace" && <ReplaceSheet {...props} onClose={close} />}
      {sheet?.kind === "more" && <MoreSheet {...props} onClose={close} />}
      {sheet?.kind === "tx" && <TransactionSheet row={sheet.row} onClose={close} />}
    </div>
  )
}

function Action(props: {
  icon: "eye-line" | "settings" | "lock" | "refresh" | "info-circle"
  title: string
  blurb: string
  onClick: () => void
  toggle?: boolean
  disabled?: boolean
  testId: string
}) {
  return (
    <button
      className={styles.row}
      onClick={props.onClick}
      disabled={props.disabled}
      data-testid={props.testId}
    >
      <Icon name={props.icon} size={20} />
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>{props.title}</span>
        <span className={styles.rowBlurb}>{props.blurb}</span>
      </span>
      {props.toggle !== undefined ? (
        <span aria-hidden>{props.toggle ? copy.on : copy.off}</span>
      ) : (
        <Icon name="chevron-right" size={16} />
      )}
    </button>
  )
}

function TransactionRow({ row, onOpen }: { row: TimelineRow; onOpen: () => void }) {
  const sign = row.cents > 0 ? "+" : "−"
  const amount = `${sign}${money(Math.abs(row.cents))}`
  const className =
    row.status === "declined" ? styles.struck : row.cents > 0 ? styles.refund : undefined
  return (
    <button className={styles.row} onClick={onOpen} data-testid="card-tx">
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>{row.title}</span>
        <span className={styles.rowBlurb}>
          {copy.status[row.status] ?? copy.statusOther} · {whenLabel(row.atSeconds)}
          {row.declineCode ? ` · ${declineWords(row.declineCode)}` : ""}
          {shortfallNote(row.shortfallCents)}
        </span>
      </span>
      <span className={`${styles.rowAmount} ${className ?? ""}`}>{amount}</span>
    </button>
  )
}
