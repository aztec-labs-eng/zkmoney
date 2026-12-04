/** The Card screen's reads, for its views. */
import {
  UNREAD,
  type CardPage,
  type CardVaultState,
  type CardVaultWithdrawal,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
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

/** The read of a card's vault, so a view tells a load from a failure. */
export function useCardVault(card: CardPage, cardId: string): QueryState<CardVaultState> {
  return useStore(card.vault(cardId))
}

/**
 * The vault's requested withdrawal, and whether its delay is over by `clock`, the page's wall clock.
 */
export function useCardWithdrawal(
  vault: CardVaultState | undefined,
  clock: ReadonlyStore<number>,
): (CardVaultWithdrawal & { due: boolean }) | undefined {
  const now = useStore(clock)
  const withdrawal = vault?.set ? vault.withdrawal : undefined
  return withdrawal && { ...withdrawal, due: now >= withdrawal.withdrawableAt }
}
