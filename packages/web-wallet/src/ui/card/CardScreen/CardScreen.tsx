import { PageHeader } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { UNREAD } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useCardData } from "@obsidion/wallet-features/flows/card/useCard"
import { Opened } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import { useCardAction } from "../useCardAction"
import { CardHome } from "./CardHome"
import { Recovery } from "./Recovery"
import { Sandbox } from "./Sandbox"
import { SetupSteps } from "./SetupSteps"
import styles from "./CardScreen.module.css"

/** `VITE_CARD_SIM_URL`: where the provider's simulator runs; the test panel shows only with it. */
const SIM_URL: string | undefined = import.meta.env.VITE_CARD_SIM_URL || undefined

/**
 * The card tab: set-up steps until the card spends, then its funds, actions and purchases. It is a
 * lazy route, so only this tab pays for the card code. The card always uses the chain.
 */
export function CardScreen() {
  const session = useSession()
  const card = session.card
  const data = useCardData(session)
  const start = useCardAction()
  const configState = useStore(data.auth.status === "ready" ? card.session.config : UNREAD)
  const config =
    configState.status === "ready"
      ? {
          defaultPerTxn: configState.value.defaultCaps.perTxn,
          defaultPerDay: configState.value.defaultCaps.perDay,
        }
      : undefined
  return (
    <div className={styles.page} data-testid="card">
      <Opened
        fire={() => {
          session.assetsWanted.set(true)
          void start.run(() => card.session.start())
        }}
      />
      <PageHeader title={copy.heading} />
      {start.error && <span className={styles.error}>{start.error}</span>}
      {data.step === "ready" && data.card && data.vault && data.summary ? (
        <CardHome
          card={card}
          data={data}
          row={data.card}
          vault={data.vault.address}
          summary={data.summary}
        />
      ) : (
        data.step !== undefined && (
          <SetupSteps card={card} data={data} step={data.step} config={config} />
        )
      )}
      {data.auth.status === "ready" && <Recovery card={card} />}
      {SIM_URL && <Sandbox simUrl={SIM_URL} cardId={data.card?.id} />}
    </div>
  )
}
