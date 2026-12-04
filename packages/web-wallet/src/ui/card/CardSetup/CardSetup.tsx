import { PrimaryGradientButton, StepTracker, type TrackerStep } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import type { CardFlow, CardTask } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardVault } from "@obsidion/wallet-features/flows/card/useCard"
import { oldVaultView, vaultFigures } from "@obsidion/wallet-features/card/cardView"
import { fmt } from "@obsidion/wallet-features/fmt"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import { CardVaultFailed } from "../CardStatus/CardStatus"
import styles from "../card.module.css"
import { PendingWithdrawal } from "../PendingWithdrawal/PendingWithdrawal"

function Failure({ flow, tasks }: { flow: CardFlow; tasks: readonly CardTask[] }) {
  const failure = useStore(flow.state, (s) => s.failure)
  if (!failure || !tasks.includes(failure.task)) return null
  return (
    <p className={styles.error} role="alert" data-testid="card-error">
      {errorMessage(failure.error)}
    </p>
  )
}

/** An approved application's setup: the card, then its vault. Each step is one call. */
export function CardSetup({ flow, card }: { flow: CardFlow; card: Card | undefined }) {
  const s = useStore(flow.state)
  const step = card ? 3 : 2
  const failed = s.failure?.task === (card ? "setUp" : "issue")
  const mark = (n: number): TrackerStep["state"] =>
    n < step ? "done" : n === step ? "current" : "todo"
  return (
    <div className={styles.column} data-testid="card-setup" data-step={step}>
      <h3 className={styles.heading}>{copy.setup.heading}</h3>
      <StepTracker
        label={copy.setup.steps}
        progress={fmt(copy.setup.progress, { step })}
        steps={[
          { label: copy.setup.approved, detail: copy.setup.approvedDetail, state: "done" },
          {
            label: copy.setup.create,
            detail: card ? fmt(copy.cardLast4, { last4: card.last4 }) : copy.setup.createDetail,
            state: mark(2),
            failed: failed && step === 2,
          },
          {
            label: copy.setup.vault,
            detail: copy.setup.vaultDetail,
            state: mark(3),
            failed: failed && step === 3,
          },
          { label: copy.setup.funds, detail: copy.setup.fundsDetail, state: "todo" },
        ]}
      />
      <Failure flow={flow} tasks={["issue", "setUp"]} />
      <PrimaryGradientButton
        title={failed ? copy.tryAgain : card ? copy.setup.vaultAction : copy.setup.createAction}
        testId="card-setup-action"
        isLoading={s.busy === "issue" || s.busy === "setUp"}
        onClick={() => void (card ? flow.setUp(card.cardId) : flow.issue())}
      />
    </div>
  )
}

/** A replacement this screen started: the cancel, the new card, its vault, then the old funds' move. */
export function ReplaceProgress({
  card,
  flow,
  from,
  to,
  vaultSet,
}: {
  card: CardPage
  flow: CardFlow
  from: Card
  to: Card
  vaultSet: boolean
}) {
  const s = useStore(flow.state)
  const oldRead = useCardVault(card, from.cardId)
  const old = oldVaultView(oldRead)
  const oldValue = oldRead.status === "ready" ? oldRead.value : undefined
  const free = old.kind === "funds" ? old.available : 0n
  const figure = vaultFigures({ available: free, held: 0n }).available
  return (
    <div className={styles.column} data-testid="card-replace-progress">
      <h3 className={styles.heading}>{copy.replace.readyHeading}</h3>
      <StepTracker
        label={copy.replace.steps}
        progress={fmt(copy.replace.progress, { step: vaultSet ? 4 : 3 })}
        steps={[
          {
            label: copy.replace.oldCancelled,
            detail: fmt(copy.cardLast4, { last4: from.last4 }),
            state: "done",
          },
          {
            label: copy.replace.newCreated,
            detail: fmt(copy.cardLast4, { last4: to.last4 }),
            state: "done",
          },
          {
            label: copy.replace.newVault,
            detail: copy.replace.newVaultDetail,
            state: vaultSet ? "done" : "current",
            failed: s.failure?.task === "setUp",
          },
          {
            label: copy.replace.move,
            detail: fmt(copy.replace.moveDetail, { amount: figure }),
            state: vaultSet ? "current" : "todo",
            failed: s.failure?.task === "withdraw",
          },
        ]}
      />
      <div className={styles.box}>
        <p className={styles.small}>{copy.replace.leave}</p>
      </div>
      <Failure flow={flow} tasks={["setUp", "withdraw"]} />
      {!vaultSet ? (
        <PrimaryGradientButton
          title={copy.tryAgain}
          isLoading={s.busy === "setUp"}
          onClick={() => void flow.setUp(to.cardId)}
        />
      ) : old.kind === "loading" ? (
        <PrimaryGradientButton title={copy.replace.move} isLoading />
      ) : old.kind === "failed" ? (
        <CardVaultFailed card={card} cardId={from.cardId} error={old.error} />
      ) : oldValue?.set && oldValue.withdrawal ? (
        <PendingWithdrawal flow={flow} cardId={from.cardId} vault={oldValue} />
      ) : free > 0n ? (
        <PrimaryGradientButton
          title={fmt(copy.replace.moveAction, { amount: figure })}
          testId="card-move-old"
          isLoading={s.busy === "withdraw"}
          onClick={() => void flow.withdraw(from.cardId, free)}
        />
      ) : (
        <PrimaryGradientButton
          title={copy.close}
          buttonStyle="secondary"
          onClick={flow.endReplacement}
        />
      )}
    </div>
  )
}
