import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import {
  GradientToggle,
  InfoBox,
  ListRow,
  PageHeader,
  PrimaryGradientButton,
  Section,
  SectionHeader,
  TextLink,
} from "@obsidion/web-ds"
import type { TransactionRow } from "@obsidion/sdk/card"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents, maskedCard, splitCents } from "@obsidion/wallet-features/card/cardFormat"
import {
  capsView,
  declineWords,
  depositLines,
  errorWords,
  exitView,
  heroOf,
  holdLines,
  lockedByOther,
  signedAmount,
} from "@obsidion/wallet-features/card/cardSelectors"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { CardArt } from "../CardArt/CardArt"
import { CapsSheet } from "../CapsSheet/CapsSheet"
import { useCard } from "../CardContext"
import { ExitSheet } from "../ExitSheet/ExitSheet"
import { FundSheet } from "../FundSheet/FundSheet"
import { ReplaceSheet } from "../ReplaceSheet/ReplaceSheet"
import { SimPanel } from "../SimPanel/SimPanel"
import { TransactionSheet } from "../TransactionSheet/TransactionSheet"
import { WithdrawSheet } from "../WithdrawSheet/WithdrawSheet"
import own from "./CardScreen.copy"

type Sheet = "fund" | "withdraw" | "exit" | "caps" | "replace" | { txn: TransactionRow }

/** The card: its funds, the card art, lock, replace, caps, withdrawals and transactions. */
export function CardScreen() {
  const { controller, snapshot } = useCard()
  const navigate = useNavigate()
  const session = useSession()
  const action = useStore(controller.action)
  const revealed = useStore(controller.revealed)
  const [sheet, setSheet] = useState<Sheet>()
  const card = snapshot?.card
  const summary = snapshot?.summary
  if (!snapshot || !card || !summary) return null
  const now = Math.floor(session.page.now() / 1000)
  const hero = heroOf(summary)
  const figure = splitCents(hero.available)
  const locked = card.userLocked || card.providerLocked || card.systemLocked
  const blocked = lockedByOther(card, summary)
  const caps = capsView(summary, now)
  const exit = exitView(summary, now)
  const busy = action.status === "working"
  const failed = action.status === "failed" ? action : undefined
  const close = () => setSheet(undefined)
  return (
    <>
      <PageHeader title={`${copy.title} ${maskedCard(card.last4)}`} />
      <h1>
        {figure.whole}
        <small>{figure.fraction}</small>
      </h1>
      <p>{fmt(copy.card.held, { held: formatCents(hero.held), total: formatCents(hero.total) })}</p>
      <CardArt last4={card.last4} locked={locked} />
      <PrimaryGradientButton
        title={copy.card.addFunds}
        leadingIcon="plus"
        onClick={() => setSheet("fund")}
      />
      <PrimaryGradientButton
        title={copy.card.withdraw}
        buttonStyle="secondary"
        onClick={() => setSheet("withdraw")}
      />
      {failed && <InfoBox tone="alert">{errorWords(failed.error)}</InfoBox>}
      {revealed ? (
        <Section>
          <ListRow title={copy.card.number} subtitle={revealed.pan} />
          <ListRow title={copy.card.expiry} subtitle={revealed.expiry} />
          <ListRow title={copy.card.cvc} subtitle={revealed.cvc} />
          <TextLink onClick={() => controller.hide()}>{copy.card.hide}</TextLink>
        </Section>
      ) : (
        <TextLink onClick={() => void controller.reveal(card.cardId)}>{copy.card.show}</TextLink>
      )}
      {failed?.name === "reveal" && <InfoBox tone="alert">{copy.card.numberFailed}</InfoBox>}
      <Section>
        <ListRow
          title={locked ? copy.card.locked : copy.card.lock}
          subtitle={locked ? copy.card.lockedSub : copy.card.lockSub}
          trailing={
            <GradientToggle
              isOn={locked}
              ariaLabel={copy.card.lock}
              onChange={(on) =>
                busy || (locked && blocked)
                  ? undefined
                  : void (on ? controller.lock(card.cardId) : controller.unlock(card.cardId))
              }
            />
          }
        />
        {locked && <InfoBox>{blocked ?? copy.card.lockedNote}</InfoBox>}
        <button type="button" onClick={() => setSheet("replace")}>
          <ListRow title={copy.card.replace} subtitle={copy.card.replaceSub} />
        </button>
        <button type="button" onClick={() => setSheet("caps")}>
          <ListRow
            title={own.capsRow}
            subtitle={
              caps.pending
                ? fmt(own.capsPending, { when: caps.pending.when })
                : fmt(own.capsRowSub, {
                    perTx: formatCents(caps.perTx),
                    perDay: formatCents(caps.perDay),
                  })
            }
          />
        </button>
      </Section>
      <SectionHeader title={copy.funds.title} as="h3" />
      <Section>
        <ListRow title={copy.funds.available} subtitle={formatCents(summary.availableFunds)} />
        <ListRow title={copy.funds.spendable} subtitle={formatCents(summary.totalSpendable)} />
        <ListRow title={copy.funds.pending} subtitle={formatCents(summary.pendingPurchases)} />
        <ListRow
          title={copy.funds.credit}
          subtitle={`${formatCents(summary.cardCredit)} · ${copy.funds.creditNote}`}
        />
        {summary.shortfall > 0n && (
          <ListRow title={copy.funds.shortfall} subtitle={formatCents(summary.shortfall)} />
        )}
        {holdLines(summary).map((hold) => (
          <ListRow key={hold.reason} title={hold.reason} subtitle={hold.amount} />
        ))}
        {depositLines(summary, now).map((deposit) => (
          <ListRow
            key={`${deposit.amount}${deposit.when}`}
            title={copy.funds.deposits}
            subtitle={fmt(copy.funds.depositAt, deposit)}
          />
        ))}
      </Section>
      {exit.phase === "none" ? (
        <TextLink onClick={() => setSheet("exit")}>{copy.withdrawSheet.independent}</TextLink>
      ) : (
        <button type="button" onClick={() => setSheet("exit")}>
          <ListRow
            title={own.exitRow}
            subtitle={
              exit.phase === "waiting"
                ? fmt(own.exitWaiting, { amount: formatCents(exit.amount), when: exit.when })
                : fmt(own.exitReady, { amount: formatCents(exit.amount) })
            }
          />
        </button>
      )}
      <SectionHeader title={copy.card.transactions} />
      {snapshot.transactions.length === 0 && <p>{copy.card.noTransactions}</p>}
      {snapshot.transactions.map((row) => (
        <button key={row.id} type="button" onClick={() => setSheet({ txn: row })}>
          <ListRow
            title={row.merchant.name}
            subtitle={[copy.status[row.status], declineWords(row)].filter(Boolean).join(" · ")}
            trailing={<span>{signedAmount(row)}</span>}
          />
        </button>
      ))}
      <TextLink onClick={() => navigate("recover")}>{own.find}</TextLink>
      <SimPanel />
      {sheet === "fund" && <FundSheet onClose={close} />}
      {sheet === "withdraw" && (
        <WithdrawSheet onClose={close} onIndependent={() => setSheet("exit")} />
      )}
      {sheet === "exit" && <ExitSheet onClose={close} />}
      {sheet === "caps" && <CapsSheet onClose={close} />}
      {sheet === "replace" && (
        <ReplaceSheet cardId={card.cardId} last4={card.last4} onClose={close} />
      )}
      {typeof sheet === "object" && (
        <TransactionSheet row={sheet.txn} last4={card.last4} onClose={close} />
      )}
    </>
  )
}
