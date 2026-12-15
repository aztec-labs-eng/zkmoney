import { PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { activeCard, cardStage } from "@obsidion/wallet-features/card/cardView"
import copy from "@obsidion/wallet-features/card/card.copy"
import { openCardFlow, type CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import type { CardRunSession } from "@obsidion/wallet-features/flows/card/vaultRunner"
import { cardConfig } from "../../../config/features"
import { errorMessage } from "../../../errors/catalog"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { CardApply } from "../CardApply/CardApply"
import { CardEligibility } from "../CardEligibility/CardEligibility"
import { CardHome } from "../CardHome/CardHome"
import { CardPending } from "../CardPending/CardPending"
import { CardSetup } from "../CardSetup/CardSetup"
import { queryError, queryValue } from "./queryValue"
import styles from "./CardScreen.module.css"

/**
 * The compiled Vault contract. Vite finds it at build time and loads it on demand; with no file,
 * the glob is empty and the card says it is not available in this build.
 */
const ARTIFACTS = import.meta.glob("../../../../../card/artifacts/vault-Vault.json", {
  import: "default",
}) as Record<string, () => Promise<unknown>>

const vaultArtifact = () => {
  const load = Object.values(ARTIFACTS)[0]
  return load ? load() : Promise.reject(new WalletError("card.artifactMissing"))
}

/**
 * The Card tab: the application, its decision, the card's setup, and the card with its funds. This
 * module and everything under it load only when a user opens the tab.
 */
export default function CardScreen() {
  const session = useSession()
  const flow = useScreenFlow({ session }, (latest) =>
    openCardFlow({
      session: latest().session as unknown as CardRunSession,
      config: cardConfig,
      artifact: vaultArtifact,
    }),
  )
  return (
    <div className={styles.page} data-testid="card">
      <PageHeader title={copy.title} />
      {cardConfig.program ? (
        <Stage flow={flow} />
      ) : (
        <p className={styles.muted}>{copy.notConfigured}</p>
      )}
    </div>
  )
}

function Stage({ flow }: { flow: CardFlow }) {
  const application = useStore(flow.application)
  const cards = useStore(flow.cards)
  const kit = useStore(flow.kit)
  const appValue = queryValue(application)
  const cardList = queryValue(cards)
  const failure =
    queryError(application) ??
    queryError(cards) ??
    (kit.status === "failed" ? kit.error : undefined)
  const settled = application.status !== "pending" && cards.status !== "pending"
  if (!settled && !failure) return <p className={styles.muted}>{copy.loading}</p>
  if (failure && (appValue === undefined || cardList === undefined)) {
    return (
      <div className={styles.stack}>
        <p className={styles.error} role="alert">
          {errorMessage(failure)}
        </p>
        <PrimaryGradientButton
          title={copy.retry}
          buttonStyle="secondary"
          onClick={() => flow.refresh()}
        />
      </div>
    )
  }
  const stage = cardStage(appValue ?? undefined, cardList)
  switch (stage) {
    case "eligibility":
      return <Start flow={flow} />
    case "pending":
    case "declined":
      return <CardPending flow={flow} declined={stage === "declined"} />
    case "setup":
      return <CardSetup flow={flow} />
    default:
      return <CardHome flow={flow} card={activeCard(cardList)} />
  }
}

/** Before an application: the country check, then the identity step and the details. */
function Start({ flow }: { flow: CardFlow }) {
  const ui = useStore(flow.state)
  return ui.started && ui.eligibility === "available" ? (
    <CardApply flow={flow} />
  ) : (
    <CardEligibility flow={flow} />
  )
}
