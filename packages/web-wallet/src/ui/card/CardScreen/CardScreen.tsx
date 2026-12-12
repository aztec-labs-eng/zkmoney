import { useStore } from "@obsidion/front-core/react"
import { openCardFlowOf, type CardSession } from "@obsidion/wallet-features/flows/card/cardSession"
import { cardConfig } from "../../../config/card"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { CardView } from "./CardView"

/**
 * The card section, over the real wallet session: its Vault is found from the account secret, its
 * transactions go through the wallet's PXE and enclave, and its figures come from the Card System.
 * The route loads this chunk only when the user opens the card tab.
 */
export function CardScreen() {
  const session = useSession()
  if (!cardConfig) return null
  return <OpenCard session={session as unknown as CardSession} />
}

function OpenCard({ session }: { session: CardSession }) {
  const flow = useScreenFlow(session, (latest) => openCardFlowOf(latest(), cardConfig!))
  const state = useStore(flow.state)
  return <CardView state={state} flow={flow} nowSeconds={Math.floor(session.page.now() / 1000)} />
}
