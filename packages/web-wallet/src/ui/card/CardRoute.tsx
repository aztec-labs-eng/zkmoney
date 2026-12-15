import { useSession } from "../../session/session"
import { readCardConfig } from "../../card/cardConfig"
import { CardScreen } from "./CardScreen/CardScreen"

/** The `/card` route. A build with no `VITE_CARD_API_URL` never routes here. */
export function CardRoute() {
  const config = readCardConfig()
  const session = useSession()
  return config ? <CardScreen session={session} config={config} /> : null
}
