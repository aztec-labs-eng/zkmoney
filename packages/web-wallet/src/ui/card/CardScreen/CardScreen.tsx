import { useState } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useCardContext, useCardStatus } from "@obsidion/wallet-features/card/useCard"
import { activeCard, cardPhase, ownerMismatch } from "@obsidion/wallet-features/card/cardView"
import type { CardCommands } from "@obsidion/wallet-features/card/cardCommands"
import type { CardContext } from "@obsidion/wallet-features/card/cardContext"
import { useSession } from "../../../session/session"
import { useOpened } from "../../parts/useScreenFlow"
import { CardPanel } from "./CardPanel"
import { FundsPanel } from "./FundsPanel"
import { HistoryPanel } from "./HistoryPanel"
import { useAction } from "./useAction"
import localCopy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

/** The card tab. Opening it asks for the card context; no other screen does. */
export function CardScreen() {
  const { card } = useSession()
  useOpened(() => card?.open())
  const status = useCardStatus(card)
  const ready = useCardContext(card)
  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        <div className={styles.card} data-testid="card-screen">
          {status === "unconfigured" && <p className={styles.note}>{copy.unavailable}</p>}
          {status === "loading" && <p className={styles.note}>{copy.phases.loading}</p>}
          {status === "failed" && <Retry onRetry={() => card?.context.retry()} />}
          {ready && <CardBody context={ready.context} commands={ready.commands} />}
        </div>
      </div>
    </div>
  )
}

function Retry({ onRetry }: { onRetry: () => void }) {
  return (
    <section className={styles.section}>
      <p className={styles.error}>{copy.failed}</p>
      <PrimaryGradientButton title={copy.retry} buttonStyle="secondary" onClick={onRetry} />
    </section>
  )
}

function CardBody({ context, commands }: { context: CardContext; commands: CardCommands }) {
  const { queries } = context
  const vault = useStore(queries.vault)
  const application = useStore(queries.application)
  const cards = useStore(queries.cards)
  const chain = useStore(queries.chain)
  const { page } = useSession()
  const phase = cardPhase({ vault, application, cards })
  const active = cards.status === "ready" ? activeCard(cards.value) : undefined
  const nowSeconds = Math.floor(page.now() / 1000)
  const foreign =
    chain.status === "ready" && ownerMismatch(chain.value, context.owner.toString(), nowSeconds)

  return (
    <>
      {phase === "loading" && <p className={styles.note}>{copy.phases.loading}</p>}
      {phase === "failed" && <Retry onRetry={() => queries.vault.refresh()} />}
      {phase === "setup" && <Setup commands={commands} />}
      {phase === "apply" && <Apply commands={commands} />}
      {phase === "pending" && <p className={styles.note}>{copy.phases.pending}</p>}
      {phase === "declined" && <p className={styles.error}>{copy.phases.declined}</p>}
      {phase === "issue" && <Issue commands={commands} />}
      {foreign && <Recover commands={commands} />}
      {phase === "active" && active && <CardPanel card={active} commands={commands} />}
      {vault.status === "ready" && (
        <FundsPanel commands={commands} summary={vault.value} chain={chain} />
      )}
      {vault.status === "ready" && <HistoryPanel context={context} />}
    </>
  )
}

function Setup({ commands }: { commands: CardCommands }) {
  const { busy, error, run } = useAction()
  return (
    <section className={styles.section} data-testid="card-setup">
      <h2 className={styles.title}>{copy.phases.setup}</h2>
      <p className={styles.note}>{copy.setup.intro}</p>
      {error && <p className={styles.error}>{error}</p>}
      <PrimaryGradientButton
        title={copy.setup.action}
        isLoading={busy}
        onClick={() => void run(() => commands.setup())}
        testId="card-setup-action"
      />
    </section>
  )
}

function Apply({ commands }: { commands: CardCommands }) {
  const [accepted, setAccepted] = useState(false)
  const { busy, error, run } = useAction()
  return (
    <section className={styles.section} data-testid="card-apply">
      <h2 className={styles.title}>{copy.phases.apply}</h2>
      <p className={styles.note}>{copy.apply.intro}</p>
      <label className={styles.row}>
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          data-testid="card-accept"
        />
        {copy.apply.accept}
      </label>
      {error && <p className={styles.error}>{error}</p>}
      <PrimaryGradientButton
        title={copy.apply.action}
        isLoading={busy}
        isDisabled={!accepted}
        onClick={() => void run(() => commands.apply())}
        testId="card-apply-action"
      />
    </section>
  )
}

function Issue({ commands }: { commands: CardCommands }) {
  const { busy, error, run } = useAction()
  return (
    <section className={styles.section} data-testid="card-issue">
      <h2 className={styles.title}>{copy.phases.issue}</h2>
      <p className={styles.note}>{copy.issue.intro}</p>
      {error && <p className={styles.error}>{error}</p>}
      <PrimaryGradientButton
        title={copy.issue.action}
        isLoading={busy}
        onClick={() => void run(() => commands.issueCard())}
        testId="card-issue-action"
      />
    </section>
  )
}

function Recover({ commands }: { commands: CardCommands }) {
  const { busy, error, run } = useAction()
  return (
    <section className={styles.section} data-testid="card-recover">
      <h2 className={styles.title}>{copy.recover.title}</h2>
      <p className={styles.note}>
        {localCopy.ownerMismatch} {copy.recover.intro}
      </p>
      {error && <p className={styles.error}>{error}</p>}
      <PrimaryGradientButton
        title={copy.recover.action}
        isLoading={busy}
        onClick={() => void run(() => commands.recoverOwner())}
      />
    </section>
  )
}
