/**
 * What the card screens call. `CardClient` of front-core is the real one. A screen test passes a fake at this
 * port, so the screens run with no services and no chain.
 */
import type {
  Applicant,
  ApplicationView,
  CardClient,
  CardView,
  VaultView,
} from "@obsidion/front-core/headless"
import type { CardVault, CardVaultState } from "@obsidion/sdk"
import { cardErrorWords, shortfallOf } from "./cardView"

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

/** A card of the Card API, and whether the Vault holds it yet. */
export type CardEntry = CardView & { registered: boolean }

/** Everything the card home reads. A read that failed carries its message, never an empty value. */
export interface CardOverview {
  vault: CardVault | undefined
  vaultState: CardVaultState | undefined
  application: ApplicationView | undefined
  cards: CardEntry[]
  balances: VaultView | undefined
  /** What the Vault owes for unpaid card payments, from its transaction notes. */
  shortfall: bigint
  /** One message per read that failed, in the client's own words. */
  errors: { vaultState?: string; application?: string; cards?: string; balances?: string }
}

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
    shortfall: 0n,
    errors: {},
  }
  if (!vault) return empty
  const overview: CardOverview = { ...empty, errors: {} }
  try {
    if (!port.hasSession) await port.openSession(vault)
  } catch (error) {
    // Without a session each service read fails with the same reason, so show it once on each.
    const reason = cardErrorWords(error)
    overview.errors = { application: reason, cards: reason, balances: reason }
    overview.vaultState = await port.vaultState(vault).catch((e: unknown) => {
      overview.errors.vaultState = cardErrorWords(e)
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
  if (vaultState.status === "fulfilled") {
    overview.vaultState = vaultState.value
    overview.shortfall = shortfallOf(vaultState.value.txns)
  } else overview.errors.vaultState = cardErrorWords(vaultState.reason)
  if (application.status === "fulfilled") overview.application = application.value
  else overview.errors.application = cardErrorWords(application.reason)
  if (cards.status === "fulfilled") {
    const onVault = new Set((overview.vaultState?.cards ?? []).map((c) => c.cardHash.toBigInt()))
    overview.cards = cards.value.map((c) => ({ ...c, registered: onVault.has(BigInt(c.cardHash)) }))
  } else overview.errors.cards = cardErrorWords(cards.reason)
  if (balances.status === "fulfilled") overview.balances = balances.value
  else overview.errors.balances = cardErrorWords(balances.reason)
  return overview
}

export type ApplyStage = "vault" | "session" | "apply" | "done"

/**
 * The apply flow's first part: the Vault (the one found, or a new one at index 0), the session, the application.
 * `onStage` tells the screen which step runs. The card is issued after the provider approves, by `finishCard`.
 */
export async function runApply(
  port: CardPort,
  args: { vault: CardVault | undefined; applicant: Applicant; onStage(stage: ApplyStage): void },
): Promise<{ vault: CardVault; application: ApplicationView }> {
  let vault = args.vault
  if (!vault) {
    args.onStage("vault")
    vault = (await port.createVault(0)).vault
  }
  args.onStage("session")
  await port.openSession(vault)
  args.onStage("apply")
  const application = await port.apply(vault, args.applicant)
  args.onStage("done")
  return { vault, application }
}

/** Issues the card of an approved application and adds it to the Vault. */
export function finishCard(port: CardPort, vault: CardVault): Promise<CardView> {
  return port.issueAndAddCard(vault)
}
