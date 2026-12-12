import { useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { createCardController, type CardController, type CardView } from "./cardController"
import type { CardSession } from "./cardWiring"

/**
 * The card tab's controller for one screen. It is built, and starts loading, the first time the
 * screen renders for this session.
 */
export function useCardController(session: CardSession): { card: CardController; view: CardView } {
  const [card] = useState(() => {
    const made = createCardController({ session })
    void made.load()
    return made
  })
  return { card, view: useStore(card.view) }
}
