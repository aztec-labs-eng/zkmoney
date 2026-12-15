import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import styles from "../CardScreen/CardScreen.module.css"

/** The application waits on the provider, or the provider did not approve it. */
export function CardPending({ declined }: { flow: CardFlow; declined: boolean }) {
  const navigate = useNavigate()
  if (declined) {
    return (
      <div className={styles.stack} data-testid="card-declined">
        <h2 className={styles.title}>{copy.application.declinedTitle}</h2>
        <p className={styles.muted}>{copy.application.declinedBody}</p>
        <PrimaryGradientButton
          title={copy.application.backToWallet}
          buttonStyle="secondary"
          onClick={() => navigate("/wallet")}
        />
      </div>
    )
  }
  return (
    <div className={styles.stack} data-testid="card-pending">
      <h2 className={styles.title}>{copy.application.pendingTitle}</h2>
      <p className={styles.muted}>{copy.application.pendingBody}</p>
      <ol className={styles.steps}>
        <li>{copy.application.received}</li>
        <li>
          {copy.application.review}: {copy.application.inProgress}
        </li>
      </ol>
    </div>
  )
}
