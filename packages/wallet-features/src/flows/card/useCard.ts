import {
  UNREAD,
  type CardApplication,
  type CardAuthState,
  type CardRow,
  type CardTransaction,
  type Page,
  type QueryState,
  type Session,
  type VaultSummary,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { currentCard, setupStep, type SetupStep } from "../../card/cardView"

/** What the hook reads of the session. */
type CardSessionParts = Pick<Session, "card"> & { page: Pick<Page, "seconds" | "now"> }

const valueOf = <T>(state: QueryState<T>): T | undefined =>
  state.status === "ready" ? state.value : undefined

export interface CardData {
  auth: CardAuthState
  step: SetupStep | undefined
  application: CardApplication | undefined
  /** The account's Vault: the first one found. */
  vault: { index: number; address: string } | undefined
  cards: readonly CardRow[] | undefined
  /** The Vault's current card. */
  card: CardRow | undefined
  summary: VaultSummary | undefined
  transactions: readonly CardTransaction[] | undefined
  /** A read failed: the screen shows the code's words with a retry. */
  failure: unknown
  /** Unix seconds. */
  nowSeconds: number
  /** Milliseconds. */
  now: number
}

/**
 * The card tab's values, each read while a view subscribes: nothing past the auth state loads until
 * the Card API takes the card auth key.
 */
export function useCardData({ card: part, page }: CardSessionParts): CardData {
  const { session } = part
  const auth = useStore(session.auth)
  const ready = auth.status === "ready"
  const applicationState = useStore(ready ? session.application : UNREAD)
  const vaultsState = useStore(ready ? session.vaults : UNREAD)
  const cardsState = useStore(ready ? session.cards : UNREAD)
  const application = valueOf(applicationState)
  const vaults = valueOf(vaultsState)
  const cards = valueOf(cardsState)
  const vault = vaults?.[0]
  const summaryState = useStore(vault ? session.summary(vault.address) : UNREAD)
  const txState = useStore(vault ? session.transactions(vault.address) : UNREAD)
  const nowSeconds = useStore(page.seconds)
  const failure = [applicationState, vaultsState, cardsState, summaryState, txState].find(
    (s) => s.status === "failed" || s.error !== undefined,
  )
  return {
    auth,
    step: setupStep({ auth, application, vaults, cards }),
    application,
    vault: vault && { index: vault.index, address: vault.address },
    cards,
    card: cards && vault ? currentCard(cards, vault.address) : undefined,
    summary: valueOf(summaryState),
    transactions: valueOf(txState),
    failure: failure && "error" in failure ? failure.error : undefined,
    nowSeconds,
    now: nowSeconds * 1000,
  }
}
