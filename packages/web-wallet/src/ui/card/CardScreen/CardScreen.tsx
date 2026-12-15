import { PageHeader } from "@obsidion/web-ds"
import type { Session } from "@obsidion/front-core"
import type { CardConfig } from "../../../card/cardConfig"
import { useCardController } from "../useCardController"
import copy from "./CardScreen.copy"
import styles from "./CardScreen.module.css"
import { CardView } from "./CardView"
import { SimPanel } from "./SimPanel"

/** The card tab: loads the account's card state and shows the screen for it. */
export function CardScreen({ session, config }: { session: Session; config: CardConfig }) {
  const { controller, state } = useCardController(session, config)
  return (
    <div className={styles.page} data-testid="card">
      <PageHeader title={copy.title} />
      <CardView state={state} controller={controller} nowMs={session.page.now()} />
      {config.simUrl && <SimPanel baseUrl={config.simUrl} state={state} controller={controller} />}
    </div>
  )
}
