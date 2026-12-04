/** The Card screen's reads, for its views. */
import { UNREAD, type CardPage, type CardVaultState } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { currentCard, selectCardScreen, type CardScreen } from "../../card/cardView"

/**
 * The screen the Card route shows. It reads the cards only for an approved application, and the
 * vault only of the current card, so it asks no service a call that would refuse the caller.
 */
export function useCardScreen(card: CardPage): CardScreen {
  const application = useStore(card.application)
  const approved = application.status === "ready" && application.value === "approved"
  const cards = useStore(approved ? card.cards : UNREAD)
  const current = cards.status === "ready" ? currentCard(cards.value) : undefined
  const vault = useStore(current ? card.vault(current.cardId) : UNREAD)
  return selectCardScreen(application, cards, vault)
}

/** A card's vault, once read. Undefined while it loads or after a failed first read. */
export function useCardVault(card: CardPage, cardId: string): CardVaultState | undefined {
  return useStore(card.vault(cardId), (s) => (s.status === "ready" ? s.value : undefined))
}
