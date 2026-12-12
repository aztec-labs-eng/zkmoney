import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import type { CardRow } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardCommands } from "@obsidion/wallet-features/card/cardCommands"
import { cardLock, cardRegistering } from "@obsidion/wallet-features/card/cardView"
import type { CardDetails } from "@obsidion/sdk"
import { useAction } from "./useAction"
import localCopy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"

/** The active card: its details, its lock and its replacement. */
export function CardPanel({ card, commands }: { card: CardRow; commands: CardCommands }) {
  const [details, setDetails] = useState<CardDetails>()
  const { busy, error, run } = useAction()
  const lock = cardLock(card)
  const registering = cardRegistering(card)
  return (
    <section className={styles.section} data-testid="card-panel">
      <h2 className={styles.title}>{copy.phases.active}</h2>
      {registering && <p className={styles.note}>{copy.registering}</p>}
      {lock === "user" && <p className={styles.note}>{localCopy.statusLocked}</p>}
      {lock === "system" && <p className={styles.note}>{localCopy.statusSystemLocked}</p>}
      {details && (
        <dl className={styles.details} data-testid="card-details">
          <dt>{copy.details.number}</dt>
          <dd>{details.pan}</dd>
          <dt>{copy.details.expiry}</dt>
          <dd>{details.expiry}</dd>
          <dt>{copy.details.cvv}</dt>
          <dd>{details.cvv}</dd>
        </dl>
      )}
      {error && <p className={styles.error}>{error}</p>}
      <div className={styles.row}>
        <PrimaryGradientButton
          title={details ? copy.details.hide : copy.details.show}
          buttonStyle="secondary"
          isLoading={busy}
          onClick={() =>
            details
              ? setDetails(undefined)
              : void run(async () => setDetails(await commands.details(card.card_id)))
          }
          testId="card-details-toggle"
        />
        {lock !== "system" && (
          <PrimaryGradientButton
            title={lock === "user" ? copy.lock.unlock : copy.lock.lock}
            buttonStyle="secondary"
            isLoading={busy}
            onClick={() =>
              void run(() =>
                lock === "user" ? commands.unlock(card.card_id) : commands.lock(card.card_id),
              )
            }
            testId="card-lock-toggle"
          />
        )}
        <PrimaryGradientButton
          title={copy.lock.replace}
          buttonStyle="secondary"
          isLoading={busy}
          onClick={() => {
            setDetails(undefined)
            void run(() => commands.replace(card.card_id))
          }}
          testId="card-replace"
        />
      </div>
    </section>
  )
}
