import {
  BalanceHeroCard,
  GradientToggle,
  MenuList,
  MenuListRow,
  Section,
  SectionHeader,
  type HomeQuickAction,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { CardInfo } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import {
  fundsView,
  heldLines,
  historyRows,
  lockState,
  pastCards,
  pendingDepositLines,
} from "@obsidion/wallet-features/card/cardView"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { usdFromCents } from "@obsidion/wallet-features/format"
import { cardConfig } from "../../../config/features"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { CardSandbox } from "../CardSandbox/CardSandbox"
import { queryValue } from "../CardScreen/queryValue"
import styles from "../CardScreen/CardScreen.module.css"
import { CapsPanel } from "../CapsPanel/CapsPanel"
import { FundPanel } from "../FundPanel/FundPanel"
import { RecoveryPanel } from "../RecoveryPanel/RecoveryPanel"
import { ReplacePanel } from "../ReplacePanel/ReplacePanel"
import { RevealPanel } from "../RevealPanel/RevealPanel"
import { TxnPanel } from "../TxnPanel/TxnPanel"
import { WithdrawPanel } from "../WithdrawPanel/WithdrawPanel"

/** Decimals of the card token while the kit builds: the Oxide token's. */
const FALLBACK_DECIMALS = 6
const PREVIEW_ROWS = 5

const splitCents = (text: string) => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** The card: what the user can spend, the actions, the lock, and the latest purchases. */
export function CardHome({ flow, card }: { flow: CardFlow; card: CardInfo | undefined }) {
  const ui = useStore(flow.state)
  const kit = useStore(flow.kit)
  const vaultState = useStore(flow.vault)
  const historyState = useStore(flow.history)
  const cards = queryValue(useStore(flow.cards))
  const { page } = useSession()
  const decimals = kit.status === "ready" ? kit.value.decimals : FALLBACK_DECIMALS
  const vault = queryValue(vaultState) ?? undefined
  if (!card) return null
  if (ui.panel !== "home") {
    const close = () => flow.dispatch({ type: "close" })
    switch (ui.panel) {
      case "fund":
        return <FundPanel flow={flow} vault={vault} decimals={decimals} onClose={close} />
      case "withdraw":
        return <WithdrawPanel flow={flow} vault={vault} decimals={decimals} onClose={close} />
      case "caps":
        return <CapsPanel flow={flow} vault={vault} decimals={decimals} onClose={close} />
      case "reveal":
        return <RevealPanel flow={flow} card={card} onClose={close} />
      case "replace":
        return <ReplacePanel flow={flow} card={card} onClose={close} />
      case "recovery":
        return <RecoveryPanel flow={flow} onClose={close} />
      case "sandbox":
        return <CardSandbox flow={flow} card={card} onClose={close} />
      case "txn":
      case "history":
        return (
          <TxnPanel
            flow={flow}
            items={queryValue(historyState) ?? []}
            decimals={decimals}
            now={page.now()}
            onClose={close}
          />
        )
    }
  }
  const funds = vault ? fundsView(vault, decimals) : undefined
  const lock = lockState(card)
  const rows = historyRows(queryValue(historyState) ?? [], decimals, page.now())
  const actions: HomeQuickAction[] = [
    {
      title: copy.card.addFunds,
      icon: "plus",
      onClick: () => flow.dispatch({ type: "open", panel: "fund" }),
    },
    {
      title: copy.card.withdraw,
      icon: "arrow-up-line",
      onClick: () => flow.dispatch({ type: "open", panel: "withdraw" }),
    },
    {
      title: copy.card.reveal,
      icon: "eye",
      onClick: () => flow.dispatch({ type: "open", panel: "reveal" }),
    },
  ]
  const locked = lock.kind !== "open"
  const caption = funds
    ? [
        funds.held ? fmt(copy.card.held, { amount: funds.held }) : undefined,
        fmt(copy.card.vaultTotal, { amount: funds.vaultTotal }),
        funds.credit ? fmt(copy.card.credit, { amount: funds.credit }) : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined
  return (
    <div className={styles.stack} data-testid="card-home">
      <BalanceHeroCard
        {...(funds ? splitCents(funds.available) : { amount: "" })}
        loading={!funds}
        caption={caption}
        amountTestId="card-available"
        actions={actions}
      />
      {funds?.shortfall && (
        <p className={styles.error} role="alert">
          {fmt(copy.card.shortfall, { amount: funds.shortfall })}
        </p>
      )}
      {lock.kind === "provider" && <p className={styles.muted}>{copy.card.providerLocked}</p>}
      {lock.kind === "exit" && <p className={styles.muted}>{copy.card.exitLocked}</p>}
      {lock.kind === "locked" && (
        <p className={styles.muted} data-testid="card-lock-note">
          {copy.card.lockNotStopped}
        </p>
      )}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      {vault && vault.pendingDeposits.length > 0 && (
        <Section>
          <SectionHeader title={copy.pending.title} />
          {pendingDepositLines(vault, decimals).map((line) => (
            <p key={line} className={styles.muted}>
              {line}
            </p>
          ))}
          <p className={styles.muted}>{copy.pending.why}</p>
        </Section>
      )}
      {vault && heldLines(vault.held, decimals).length > 0 && (
        <Section>
          <SectionHeader title={copy.held.title} />
          {heldLines(vault.held, decimals).map((line) => (
            <p key={line} className={styles.muted}>
              {line}
            </p>
          ))}
        </Section>
      )}
      <MenuList ariaLabel={copy.card.title}>
        <MenuListRow
          icon="lock"
          title={locked ? copy.card.lockedTitle : copy.card.lock}
          subtitle={locked ? copy.card.lockedSub : copy.card.lockSub}
          control={
            <GradientToggle
              isOn={locked}
              ariaLabel={copy.card.lock}
              onChange={(on) => {
                if (lock.kind === "open" || (lock.kind === "locked" && lock.liftable))
                  void flow.lock(card.cardId, on)
              }}
            />
          }
        />
        <MenuListRow
          icon="shield-check"
          title={copy.card.caps}
          subtitle={
            vault
              ? fmt(copy.card.capsSub, {
                  perTxn: usdFromCents(BigInt(vault.caps.perTxn) / 10n ** BigInt(decimals - 2)),
                  perDay: usdFromCents(BigInt(vault.caps.perDay) / 10n ** BigInt(decimals - 2)),
                })
              : undefined
          }
          onClick={() => flow.dispatch({ type: "open", panel: "caps" })}
        />
        <MenuListRow
          icon="key"
          title={copy.card.replace}
          subtitle={copy.card.replaceSub}
          onClick={() => flow.dispatch({ type: "open", panel: "replace" })}
        />
        <MenuListRow
          icon="search"
          title={copy.recovery.title}
          onClick={() => flow.dispatch({ type: "open", panel: "recovery" })}
        />
        {cardConfig.sandbox && (
          <MenuListRow
            icon="bolt"
            title={copy.sandbox.title}
            onClick={() => flow.dispatch({ type: "open", panel: "sandbox" })}
          />
        )}
      </MenuList>
      <Section>
        <SectionHeader
          title={copy.history.title}
          action={
            rows.length > PREVIEW_ROWS
              ? {
                  label: copy.history.viewAll,
                  onClick: () => flow.dispatch({ type: "open", panel: "history" }),
                }
              : undefined
          }
        />
        {rows.length === 0 ? (
          <p className={styles.muted}>{copy.history.empty}</p>
        ) : (
          <MenuList ariaLabel={copy.history.title}>
            {rows.slice(0, PREVIEW_ROWS).map((row) => (
              <MenuListRow
                key={row.id}
                icon={row.kind === "refund" ? "arrow-down-line" : "credit-card"}
                title={row.merchant}
                subtitle={`${row.status} · ${row.when}`}
                value={row.amount}
                onClick={() => flow.dispatch({ type: "open", panel: "txn", txn: row.id })}
              />
            ))}
          </MenuList>
        )}
      </Section>
      {pastCards(cards).length > 0 && (
        <p className={styles.muted}>
          {pastCards(cards)
            .map((c) => `•••• ${c.last4}`)
            .join(", ")}
        </p>
      )}
    </div>
  )
}
