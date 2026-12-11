import { openCardFlow, type CardFlowDeps } from "@obsidion/wallet-features/flows/card/cardFlow"
import copy from "@obsidion/wallet-features/card/CardScreen.copy"
import { useScreenFlow } from "../parts/useScreenFlow"
import { CardScreen } from "./CardScreen/CardScreen"
import { useCardFlowDeps } from "./cardDeps"

function OpenCard({ deps }: { deps: CardFlowDeps }) {
  const flow = useScreenFlow(deps, () => openCardFlow(deps))
  return <CardScreen flow={flow} />
}

/**
 * The route of the card feature. `App.tsx` loads it with `lazy`, so the card code is a chunk of its own that other
 * screens never download.
 */
export default function CardRoute() {
  const deps = useCardFlowDeps()
  if (!deps) return <p data-testid="card-unavailable">{copy.unavailable}</p>
  return <OpenCard deps={deps} />
}
