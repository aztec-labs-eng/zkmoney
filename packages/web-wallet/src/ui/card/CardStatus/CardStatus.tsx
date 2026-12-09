import { useNavigate } from "react-router-dom"
import { PrimaryGradientButton, SkeletonBlock, Spinner, StepTracker } from "@obsidion/web-ds"
import type { CardPage } from "@obsidion/front-core"
import { currentCard } from "@obsidion/wallet-features/card/cardView"
import copy from "@obsidion/wallet-features/card/card.copy"
import { errorMessage } from "../../../errors/catalog"
import styles from "../card.module.css"

/** The card view's shape while its reads are out. */
export function CardLoading() {
  return (
    <div className={styles.column} aria-busy data-testid="card-loading">
      <SkeletonBlock width="100%" height={230} radius={18} />
      <SkeletonBlock width="100%" height={56} radius={12} />
      <SkeletonBlock width="100%" height={60} radius={14} />
      {[0, 1, 2].map((i) => (
        <SkeletonBlock key={i} width="100%" height={48} radius={10} />
      ))}
    </div>
  )
}

/** A gating read failed. Try again reads the application, the cards and the current card's vault again. */
export function CardLoadFailed({ card, error }: { card: CardPage; error: unknown }) {
  return (
    <div className={`${styles.box} ${styles.center}`} role="alert" data-testid="card-load-failed">
      <b>{copy.view.loadFailed}</b>
      <p className={styles.small}>{errorMessage(error)}</p>
      <PrimaryGradientButton
        title={copy.tryAgain}
        buttonStyle="secondary"
        testId="card-load-retry"
        onClick={() => {
          card.application.refresh()
          card.cards.refresh()
          const cards = card.cards.get()
          const current = cards.status === "ready" ? currentCard(cards.value) : undefined
          if (current) card.vault(current.cardId).refresh()
        }}
      />
    </div>
  )
}

/** A vault read failed: its funds are unknown. Try again reads the vault again. */
export function CardVaultFailed({
  card,
  cardId,
  error,
}: {
  card: CardPage
  cardId: string
  error: unknown
}) {
  return (
    <>
      <p className={styles.error} role="alert" data-testid="card-vault-failed">
        {errorMessage(error)}
      </p>
      <PrimaryGradientButton
        title={copy.tryAgain}
        buttonStyle="secondary"
        testId="card-vault-retry"
        onClick={() => card.vault(cardId).refresh()}
      />
    </>
  )
}

/** The provider reviews the application. The application's poll moves the screen on. */
export function CardPending() {
  return (
    <div className={`${styles.column} ${styles.center}`} data-testid="card-pending">
      <Spinner size={40} />
      <h3 className={styles.heading}>{copy.pending.heading}</h3>
      <p className={styles.body}>{copy.pending.body}</p>
      <div style={{ textAlign: "left", alignSelf: "stretch" }}>
        <StepTracker
          label={copy.pending.review}
          progress={copy.pending.inProgress}
          steps={[
            { label: copy.pending.sent, state: "done" },
            { label: copy.pending.review, detail: copy.pending.inProgress, state: "current" },
          ]}
        />
      </div>
    </div>
  )
}

/** The provider declined. The provider has no resubmit call, so the screen offers no new application. */
export function CardDeclined() {
  const navigate = useNavigate()
  return (
    <div className={styles.column} data-testid="card-declined">
      <h3 className={styles.heading}>{copy.declined.heading}</h3>
      <p className={styles.body}>{copy.declined.body}</p>
      <PrimaryGradientButton
        title={copy.declined.home}
        buttonStyle="secondary"
        onClick={() => navigate("/")}
      />
    </div>
  )
}
