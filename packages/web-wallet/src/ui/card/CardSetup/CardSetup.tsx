import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { errorMessage } from "../../../errors/catalog"
import styles from "../CardScreen/CardScreen.module.css"

/** An approved application with no card on a vault yet: deploy the vault, register it, add the card. */
export function CardSetup({ flow }: { flow: CardFlow }) {
  const ui = useStore(flow.state)
  const [keep, setKeep] = useState(true)
  const steps = copy.setup.steps
  const running = ui.busy === "setup"
  return (
    <div className={styles.stack} data-testid="card-setup">
      <h2 className={styles.title}>{copy.setup.title}</h2>
      <ol className={styles.steps}>
        <li>
          {steps.approved.title}: {steps.approved.body}
        </li>
        <li>
          {steps.card.title}: {steps.card.body}
        </li>
        <li>
          {steps.vault.title}: {steps.vault.body}
        </li>
        <li>
          {steps.funds.title}: {steps.funds.body}
        </li>
      </ol>
      <label className={styles.checkbox}>
        <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
        <span>
          {copy.setup.registerKeep}
          <br />
          <span className={styles.muted}>{copy.setup.registerKeepNote}</span>
        </span>
      </label>
      {running && ui.setupStep && (
        <p className={styles.muted}>{copy.setup.working[ui.setupStep]}</p>
      )}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.setup.create}
        isLoading={running}
        onClick={() => void flow.setup(keep)}
        testId="card-create"
      />
    </div>
  )
}
