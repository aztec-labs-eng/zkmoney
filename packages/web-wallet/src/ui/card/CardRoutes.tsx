import { useEffect, useMemo } from "react"
import { Route, Routes } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import { EmptyState, PageHeader } from "@obsidion/web-ds"
import { openCardController } from "@obsidion/wallet-features/flows/card/cardController"
import copy from "@obsidion/wallet-features/card/card.copy"
import { cardEnv } from "../../config/card"
import { useSession } from "../../session/session"
import { CardContext, type CardView } from "./CardContext"
import { CardHome } from "./CardHome"
import { RecoveryScreen } from "./RecoveryScreen/RecoveryScreen"

/** The Card tab, loaded as its own chunk. The controller lives as long as this component. */
export function CardRoutes() {
  const session = useSession()
  const controller = useMemo(
    () =>
      openCardController(session, cardEnv(), {
        secretKey: () => session.page.auth.getSecretKey(),
        query: session.page.query,
        now: session.page.now,
      }),
    [session],
  )
  useEffect(() => () => controller.close(), [controller])
  const entry = useStore(controller.snapshot)
  const view: CardView = {
    controller,
    snapshot: entry.status === "ready" ? entry.value : undefined,
    failed: entry.status === "failed",
  }
  return (
    <CardContext.Provider value={view}>
      <Routes>
        <Route index element={<CardHome />} />
        <Route path="recover" element={<RecoveryScreen />} />
        <Route
          path="*"
          element={
            <>
              <PageHeader title={copy.title} />
              <EmptyState title={copy.errors.generic} />
            </>
          }
        />
      </Routes>
    </CardContext.Provider>
  )
}
