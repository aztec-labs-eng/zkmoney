import { useStore } from "@obsidion/front-core/react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardStage } from "@obsidion/wallet-features/card/cardView"
import type { CardConfig } from "@obsidion/wallet-features/flows/card/cardConfig"
import type { CardWallet } from "@obsidion/wallet-features/flows/card/createCardWallet"
import { cardConfig } from "../../config/features"
import { CardHome } from "./CardHome"
import { ApplyScreen, DeclinedScreen, ReviewingScreen, SetupScreen } from "./CardOnboarding"
import styles from "./card.module.css"
import { failureWords } from "./cardText"
import { useCardWallet } from "./useCardWallet"

/** The card tab: lazy-loaded (B-NFR-39), so none of it loads before the user opens it. */
export default function CardRoute() {
  if (!cardConfig) {
    return (
      <div className={styles.centered} data-testid="card-off">
        <h1 className={styles.title}>{copy.title}</h1>
        <div className={styles.sub}>{copy.apply.notAvailable}</div>
      </div>
    )
  }
  return <CardTab config={cardConfig} />
}

function CardTab({ config }: { config: CardConfig }) {
  const { state: wallet, retry } = useCardWallet(config)
  if (wallet.status === "pending") {
    return (
      <div className={styles.centered} data-testid="card-loading">
        {copy.loading}
      </div>
    )
  }
  if (wallet.status === "failed") {
    return (
      <div className={styles.centered} data-testid="card-failed">
        <div className={styles.error}>
          {copy.loadFailed} {failureWords(wallet.error)}
        </div>
        <PrimaryGradientButton title={copy.retry} onClick={retry} />
      </div>
    )
  }
  return <CardStages wallet={wallet.value} config={config} />
}

function CardStages({ wallet, config }: { wallet: CardWallet; config: CardConfig }) {
  const { controller, deps } = wallet
  const state = useStore(controller.state)
  if (!state.overview) {
    return state.kind === "failed" ? (
      <div className={styles.centered} data-testid="card-failed">
        <div className={styles.error}>
          {copy.loadFailed} {failureWords(state.error)}
        </div>
        <PrimaryGradientButton title={copy.retry} onClick={() => void controller.refresh()} />
      </div>
    ) : (
      <div className={styles.centered} data-testid="card-loading">
        {copy.loading}
      </div>
    )
  }
  const { overview } = state
  const props = { controller, deps, overview, state }
  switch (cardStage(overview)) {
    case "apply":
      return <ApplyScreen {...props} />
    case "reviewing":
      return <ReviewingScreen {...props} />
    case "declined":
      return <DeclinedScreen {...props} />
    case "set-up":
      return <SetupScreen {...props} />
    case "card":
      return <CardHome {...props} config={config} />
  }
}
