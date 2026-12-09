import { GradientText } from "@obsidion/web-ds"
import { Navigate } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import type { CardPage } from "@obsidion/front-core"
import { openCardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { useCardScreen } from "@obsidion/wallet-features/flows/card/useCard"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import { CardApply } from "../CardApply/CardApply"
import { CardSandboxTools } from "../CardSandboxTools/CardSandboxTools"
import { CardDeclined, CardLoadFailed, CardLoading, CardPending } from "../CardStatus/CardStatus"
import { CardSetup, ReplaceProgress } from "../CardSetup/CardSetup"
import { CardCancelled, CardView } from "../CardView/CardView"
import styles from "../card.module.css"

/** The Card route. A Page with no card program has no Card section, so the route leads Home. */
export function CardScreen() {
  const { card } = useSession().page
  if (!card) return <Navigate to="/" replace />
  return <CardRoute card={card} />
}

function CardRoute({ card }: { card: CardPage }) {
  const flow = useScreenFlow({}, () => openCardFlow({ card }))
  const replacement = useStore(flow.state, (s) => s.replacement)
  const screen = useCardScreen(card)
  const phone = usePhoneLayout()
  const sandbox = useSession().page.config.card?.tools === true
  const body = (() => {
    if (replacement?.to)
      return (
        <ReplaceProgress
          card={card}
          flow={flow}
          from={replacement.from}
          to={replacement.to}
          vaultSet={replacement.vaultSet}
        />
      )
    switch (screen.kind) {
      case "loading":
        return <CardLoading />
      case "failed":
        return <CardLoadFailed card={card} error={screen.error} />
      case "apply":
        return <CardApply card={card} flow={flow} />
      case "pending":
        return <CardPending />
      case "declined":
        return <CardDeclined />
      case "setup":
        return <CardSetup flow={flow} card={screen.card} />
      case "cancelled":
        return <CardCancelled card={card} flow={flow} cancelled={screen.card} />
      case "card":
        return <CardView card={card} flow={flow} current={screen.card} />
    }
  })()
  return (
    <div
      className={`ww-panel ${styles.panel} ${screen.kind === "card" && !phone ? styles.wide : ""}`}
      data-testid="card-screen"
      data-screen={screen.kind}
    >
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className={`ww-panel__scroll ${styles.screen}`}>
        {body}
        {sandbox && !replacement?.to && (
          <CardSandboxTools
            card={card}
            flow={flow}
            kind={screen.kind}
            current={screen.kind === "card" || screen.kind === "setup" ? screen.card : undefined}
          />
        )}
      </div>
    </div>
  )
}
