import { useState } from "react"
import {
  ActivityListRow,
  CardArt,
  CardTransactionTable,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  SkeletonBlock,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardVault } from "@obsidion/wallet-features/flows/card/useCard"
import {
  oldVaultView,
  selectCardRows,
  vaultFigures,
  type CardRowView,
} from "@obsidion/wallet-features/card/cardView"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import { useSession } from "../../../session/session"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { CardFundsModal } from "../CardFundsModal/CardFundsModal"
import { CardVaultFailed } from "../CardStatus/CardStatus"
import { CardTransactionModal } from "../CardTransactionModal/CardTransactionModal"
import { PendingWithdrawal } from "../PendingWithdrawal/PendingWithdrawal"
import { ReplaceCardSheet } from "../ReplaceCardSheet/ReplaceCardSheet"
import styles from "../card.module.css"

type Sheet = "deposit" | "withdraw" | "replace" | { transactionId: string }

/** The main Card view: the balance, the actions, the lock and the transactions, pending first. */
export function CardView({
  card,
  flow,
  current,
}: {
  card: CardPage
  flow: CardFlow
  current: Card
}) {
  const phone = usePhoneLayout()
  const [sheet, setSheet] = useState<Sheet>()
  const read = useCardVault(card, current.cardId)
  const vault = read.status === "ready" ? read.value : undefined
  const figures = vault?.set ? vaultFigures(vault) : undefined
  const close = () => setSheet(undefined)
  const head = (
    <div className={styles.column}>
      <CardArt
        brand={copy.cardArt.brand}
        number={fmt(copy.cardLast4, { last4: current.last4 })}
        footLeft={copy.cardArt.virtual}
        footRight={copy.cardArt.network}
        lockedLabel={current.locked ? copy.cardArt.locked : undefined}
      />
      {figures && (
        <div className={styles.balance} data-testid="card-balance">
          <span className={styles.small}>{copy.view.available}</span>
          <span className={styles.amount}>{figures.available}</span>
          <div className={styles.figures}>
            <span>
              {copy.view.held} <span className={styles.held}>{figures.held}</span>
            </span>
            <span>{fmt(copy.view.total, { amount: figures.total })}</span>
          </div>
          {vault?.set && vault.cardCredit > 0n && (
            <span className={styles.small} data-testid="card-credit">
              {fmt(copy.view.credit, { amount: figures.credit })}
            </span>
          )}
        </div>
      )}
      <PendingWithdrawal flow={flow} cardId={current.cardId} vault={vault} />
      <div className={styles.actions}>
        <Action icon="plus" label={copy.view.addFunds} onClick={() => setSheet("deposit")} />
        <Action
          icon="tray-withdraw"
          label={copy.view.withdraw}
          onClick={() => setSheet("withdraw")}
        />
        <Action icon="refresh" label={copy.view.replace} onClick={() => setSheet("replace")} />
      </div>
      <LockRow flow={flow} current={current} />
      {current.locked && <div className={styles.banner}>{copy.view.lockCaveat}</div>}
      <OldVaults card={card} flow={flow} />
    </div>
  )
  const list = (
    <Transactions
      card={card}
      current={current}
      phone={phone}
      onOpen={(transactionId) => setSheet({ transactionId })}
    />
  )
  return (
    <>
      {phone ? (
        <div className={styles.column}>
          {head}
          {list}
        </div>
      ) : (
        <div className={styles.split}>
          {head}
          <div className={styles.column}>
            <h2 className={styles.heading} style={{ fontSize: 22 }}>
              {copy.view.transactions}
            </h2>
            {list}
          </div>
        </div>
      )}
      {(sheet === "deposit" || sheet === "withdraw") && (
        <CardFundsModal
          card={card}
          flow={flow}
          current={current}
          direction={sheet}
          onClose={close}
        />
      )}
      {sheet === "replace" && (
        <ReplaceCardSheet card={card} flow={flow} current={current} onClose={close} />
      )}
      {typeof sheet === "object" && (
        <CardTransactionModal
          card={card}
          current={current}
          transactionId={sheet.transactionId}
          onClose={close}
        />
      )}
    </>
  )
}

function Action({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button type="button" className={`zkm-pressable ${styles.action}`} onClick={onClick}>
      <Icon name={icon} size={20} />
      {label}
    </button>
  )
}

/** The lock switch. It shows the lock the provider last confirmed, and a failed change says so. */
function LockRow({ flow, current }: { flow: CardFlow; current: Card }) {
  const s = useStore(flow.state)
  const failed = s.failure && (s.failure.task === "lock" || s.failure.task === "unlock")
  return (
    <>
      <div className={styles.lockRow} data-testid="card-lock" data-locked={current.locked}>
        <div>
          <b>{current.locked ? copy.view.locked : copy.view.lock}</b>
          <span>{current.locked ? copy.view.lockedDetail : copy.view.lockDetail}</span>
        </div>
        <GradientToggle
          isOn={current.locked}
          onChange={(locked) => void flow.setLock(current.cardId, locked)}
        />
      </div>
      {failed && s.failure && (
        <div className={styles.box} role="alert" data-testid="card-lock-failed">
          <b>{copy.view.failedHeading}</b>
          <p className={styles.small}>
            {s.failure.task === "lock" ? copy.view.lockFailed : copy.view.unlockFailed}
          </p>
          <PrimaryGradientButton
            title={copy.tryAgain}
            isLoading={s.busy === "lock" || s.busy === "unlock"}
            onClick={() => void flow.setLock(current.cardId, s.failure?.task === "lock")}
          />
        </div>
      )}
    </>
  )
}

function Transactions({
  card,
  current,
  phone,
  onOpen,
}: {
  card: CardPage
  current: Card
  phone: boolean
  onOpen: (transactionId: string) => void
}) {
  const { page } = useSession()
  const now = useStore(page.wallClock)
  const read = useStore(card.transactions(current.cardId))
  if (read.status === "pending")
    return (
      <div className={styles.column} aria-busy>
        {[0, 1, 2].map((i) => (
          <SkeletonBlock key={i} width="100%" height={48} radius={10} />
        ))}
      </div>
    )
  if (read.status === "failed")
    return (
      <div className={`${styles.box} ${styles.center}`} role="alert" data-testid="card-read-failed">
        <b>{copy.view.readFailed}</b>
        <p className={styles.small}>{copy.view.readFailedDetail}</p>
        <PrimaryGradientButton
          title={copy.tryAgain}
          buttonStyle="secondary"
          onClick={() => card.transactions(current.cardId).refresh()}
        />
      </div>
    )
  const rows = selectCardRows(read.value.rows, now)
  if (rows.pending.length + rows.settled.length === 0)
    return (
      <div className={`${styles.box} ${styles.center}`} data-testid="card-empty">
        <b>{copy.view.empty}</b>
        <p className={styles.small}>{copy.view.emptyDetail}</p>
      </div>
    )
  // The description column shows once the provider sends descriptions; the status takes its place before.
  const described = [...rows.pending, ...rows.settled].some((row) => row.description)
  if (!phone)
    return (
      <CardTransactionTable
        columns={
          described
            ? [copy.table.description, copy.table.merchant, copy.table.date, copy.table.amount]
            : [copy.table.merchant, copy.table.status, copy.table.date, copy.table.amount]
        }
        groups={[
          { label: copy.view.pendingGroup, tone: "pending" as const, rows: rows.pending },
          { label: copy.view.settled, rows: rows.settled },
        ]
          .filter((group) => group.rows.length > 0)
          .map((group) => ({
            ...group,
            rows: group.rows.map((row) => ({
              id: row.transactionId,
              cells: described
                ? ([row.description ?? "", row.merchant, row.date] as const)
                : ([row.merchant, row.status ?? copy.status.settled, row.date] as const),
              amount: row.amount,
            })),
          }))}
        onRowClick={onOpen}
      />
    )
  const group = (label: string, list: CardRowView[], pending = false) =>
    list.length > 0 && (
      <>
        <p className={pending ? styles.sectionPending : styles.section}>{label}</p>
        {list.map((row) => (
          <ActivityListRow
            key={row.transactionId}
            counterparty={row.merchant}
            timestamp={
              row.description
                ? fmt(copy.rowLine, { description: row.description, date: row.date })
                : row.date
            }
            amount={row.amount}
            statusLabel={row.status}
            onClick={() => onOpen(row.transactionId)}
          />
        ))}
      </>
    )
  return (
    <div className={styles.column} style={{ gap: 4 }} data-testid="card-transactions">
      {group(copy.view.pending, rows.pending, true)}
      {group(copy.view.settled, rows.settled)}
    </div>
  )
}

/** The vaults of cancelled cards that still hold funds, until the person moves them out. */
function OldVaults({ card, flow }: { card: CardPage; flow: CardFlow }) {
  const cancelled = useStore(card.cards, (s) =>
    s.status === "ready" ? s.value.filter((c) => c.status === "cancelled") : [],
  )
  return (
    <>
      {cancelled.map((old) => (
        <OldVault key={old.cardId} card={card} flow={flow} old={old} />
      ))}
    </>
  )
}

function OldVault({
  card,
  flow,
  old,
  always = false,
}: {
  card: CardPage
  flow: CardFlow
  old: Card
  /** Shows an empty vault too, as the cancelled screen does. */
  always?: boolean
}) {
  const s = useStore(flow.state)
  const read = useCardVault(card, old.cardId)
  const view = oldVaultView(read)
  const vault = read.status === "ready" ? read.value : undefined
  if (!always && view.kind === "empty") return null
  const available = view.kind === "funds" ? view.available : 0n
  const figures = vaultFigures({ available, held: view.kind === "funds" ? view.held : 0n })
  return (
    <div className={styles.box} data-testid="card-old-vault">
      <div className={styles.row}>
        <b>{fmt(copy.cancelled.oldVaultLast4, { last4: old.last4 })}</b>
        {view.kind === "loading" ? (
          <SkeletonBlock width={72} height={18} radius={6} />
        ) : (
          view.kind !== "failed" && <span>{figures.available}</span>
        )}
      </div>
      {view.kind === "funds" && view.held > 0n && (
        <span className={styles.small}>
          {copy.view.held} <span className={styles.held}>{figures.held}</span>
        </span>
      )}
      {view.kind === "failed" && (
        <CardVaultFailed card={card} cardId={old.cardId} error={view.error} />
      )}
      {s.failure?.task === "withdraw" && (
        <p className={styles.error} role="alert">
          {errorMessage(s.failure.error)}
        </p>
      )}
      {vault?.set && vault.withdrawal ? (
        <PendingWithdrawal flow={flow} cardId={old.cardId} vault={vault} />
      ) : (
        available > 0n && (
          <PrimaryGradientButton
            title={copy.cancelled.move}
            buttonStyle="secondary"
            isLoading={s.busy === "withdraw"}
            onClick={() => void flow.withdraw(old.cardId, available)}
          />
        )
      )}
    </div>
  )
}

/** Every card is cancelled: the old vault's funds, and a new card. */
export function CardCancelled({
  card,
  flow,
  cancelled,
}: {
  card: CardPage
  flow: CardFlow
  cancelled: Card
}) {
  const s = useStore(flow.state)
  return (
    <div className={styles.column} data-testid="card-cancelled">
      <h3 className={styles.heading}>{copy.cancelled.heading}</h3>
      <p className={styles.body}>{fmt(copy.cancelled.body, { last4: cancelled.last4 })}</p>
      <OldVault card={card} flow={flow} old={cancelled} always />
      {s.failure?.task === "issue" && (
        <p className={styles.error} role="alert">
          {errorMessage(s.failure.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.cancelled.newCard}
        testId="card-new"
        isLoading={s.busy === "issue"}
        onClick={() => void flow.issue()}
      />
    </div>
  )
}
