import type {
  ApplicationResult,
  CardSummary,
  CardTransaction,
  Decision,
  VaultSummary,
} from "@obsidion/front-core/headless"
import type { VaultView } from "@obsidion/sdk"
import { cardRefusal } from "@obsidion/front-core/headless"
import { withCardAuth } from "./cardFlows"
import type { CardDeps } from "./cardPorts"

/** Everything the card tab shows, as the Card System and the Vault report it. */
export interface CardOverview {
  /** Undefined until the user has applied. */
  application: ApplicationResult | undefined
  vaults: VaultSummary[]
  /** Every card of the account, replaced and cancelled ones included (B-UFR-8). */
  cards: CardSummary[]
  transactions: Record<string, CardTransaction[]>
  decisions: Decision[]
  /** What the Vault itself shows: the caps, controller, cards and exit. Missing while it cannot be read. */
  chain: Record<string, VaultView>
  /** The L2 clock at the read, in unix seconds. The caps and the exit follow it, not the wall clock. */
  l2Seconds: number
}

async function bestEffort<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    return undefined
  }
}

/** Reads the Card System and each Vault. A read of one Vault that fails leaves it out of `chain`. */
export async function loadOverview(
  deps: CardDeps,
  handleOf: (
    summary: VaultSummary,
  ) => Promise<Parameters<CardDeps["chain"]["readState"]>[0] | undefined>,
): Promise<CardOverview> {
  const { api, chain } = deps
  const application = await withCardAuth(deps, async () => {
    try {
      return await api.application()
    } catch (error) {
      if (cardRefusal(error)?.status === 404) return undefined
      throw error
    }
  })
  const [vaults, cards, decisions] = await withCardAuth(deps, () =>
    Promise.all([api.listVaults(), api.listCards(), api.decisions()]),
  )
  const transactions: Record<string, CardTransaction[]> = {}
  await Promise.all(
    cards.map(async (card) => {
      transactions[card.id] = (await bestEffort(() => api.cardTransactions(card.id))) ?? []
    }),
  )
  const views: CardOverview["chain"] = {}
  await Promise.all(
    vaults.map(async (summary) => {
      const handle = await bestEffort(() => handleOf(summary))
      const state = handle && (await bestEffort(() => chain.readState(handle)))
      if (state) views[summary.address.toLowerCase()] = state
    }),
  )
  const l2 = await bestEffort(() => chain.l2Now())
  return {
    application,
    vaults,
    cards,
    transactions,
    decisions,
    chain: views,
    l2Seconds: l2 === undefined ? 0 : Number(l2),
  }
}
