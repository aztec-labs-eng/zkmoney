/**
 * What the card screens call. `CardClient` of front-core is the real one. A screen test passes a fake at this
 * port, so the screens run with no services and no chain.
 */
import type {
  ApplicationView,
  CardClient,
  CardView,
  VaultBalanceView,
} from "@obsidion/front-core"
import type { CardVault, CardVaultState } from "@obsidion/sdk"

export type CardPort = Pick<
  CardClient,
  | "hasSession"
  | "discover"
  | "createVault"
  | "fund"
  | "vaultState"
  | "openSession"
  | "apply"
  | "application"
  | "issueAndAddCard"
  | "addCard"
  | "cards"
  | "lock"
  | "unlock"
  | "replace"
  | "revealDetails"
  | "history"
  | "balances"
  | "setCaps"
  | "withdraw"
  | "requestExit"
  | "completeExit"
  | "changeController"
>

/** Everything the card home reads. A read that failed carries its message, never an empty value. */
export interface CardOverview {
  vault: CardVault | undefined
  vaultState: CardVaultState | undefined
  application: ApplicationView | undefined
  cards: CardView[]
  balances: VaultBalanceView | undefined
  /** One message per read that failed, in the client's own words. */
  errors: { vaultState?: string; application?: string; cards?: string; balances?: string }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Reads the account's card state: the Vault from the chain by index, then the services' views. A new device with
 * the master secret gets the same result (UFR 21). Reads after the Vault do not stop one another.
 */
export async function loadCardOverview(port: CardPort): Promise<CardOverview> {
  const [vault] = await port.discover()
  const empty: CardOverview = {
    vault,
    vaultState: undefined,
    application: undefined,
    cards: [],
    balances: undefined,
    errors: {},
  }
  if (!vault) return empty
  const overview: CardOverview = { ...empty, errors: {} }
  try {
    if (!port.hasSession) await port.openSession(vault)
  } catch (error) {
    // Without a session each service read fails with the same reason, so show it once on each.
    const reason = message(error)
    overview.errors = { application: reason, cards: reason, balances: reason }
    overview.vaultState = await port.vaultState(vault).catch((e: unknown) => {
      overview.errors.vaultState = message(e)
      return undefined
    })
    return overview
  }
  const [vaultState, application, cards, balances] = await Promise.allSettled([
    port.vaultState(vault),
    port.application(),
    port.cards(),
    port.balances(),
  ])
  if (vaultState.status === "fulfilled") overview.vaultState = vaultState.value
  else overview.errors.vaultState = message(vaultState.reason)
  if (application.status === "fulfilled") overview.application = application.value
  else overview.errors.application = message(application.reason)
  if (cards.status === "fulfilled") overview.cards = cards.value
  else overview.errors.cards = message(cards.reason)
  if (balances.status === "fulfilled") overview.balances = balances.value
  else overview.errors.balances = message(balances.reason)
  return overview
}

export type ApplyStage = "vault" | "session" | "apply" | "done"

/**
 * The apply flow's first part: the Vault (the one found, or a new one at index 0), the session, the application.
 * `onStage` tells the screen which step runs. The card is issued after the provider approves, by `finishCard`.
 */
export async function runApply(
  port: CardPort,
  args: { vault: CardVault | undefined; termsAcceptedAt: number; onStage(stage: ApplyStage): void },
): Promise<{ vault: CardVault; application: ApplicationView }> {
  let vault = args.vault
  if (!vault) {
    args.onStage("vault")
    vault = (await port.createVault(0)).vault
  }
  args.onStage("session")
  await port.openSession(vault)
  args.onStage("apply")
  const application = await port.apply(vault, args.termsAcceptedAt)
  args.onStage("done")
  return { vault, application }
}

/** Issues the card of an approved application and adds it to the Vault. */
export function finishCard(port: CardPort, vault: CardVault): Promise<CardView> {
  return port.issueAndAddCard(vault)
}
