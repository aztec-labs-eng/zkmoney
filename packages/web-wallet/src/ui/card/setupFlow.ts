import type { CardClient, UserVault } from "@obsidion/card"
import { WalletError } from "@obsidion/front-core"

export type SetupStep = "vault" | "issue" | "add" | "register"

export interface SetupDeps {
  onStep: (step: SetupStep | undefined) => void
}

/**
 * The card setup, in the order of design 6.1: create and fund the Vault in one transaction, ask for the card, add the
 * card to the Vault with its binding and a co-signature, and register the Vault with the Card System. An interrupted
 * setup resumes from what the Card System and the chain already hold: it never creates or funds a second Vault.
 */
export async function setUpCard(
  client: CardClient,
  input: { units: bigint; retainKeys: boolean },
  deps: SetupDeps,
): Promise<true> {
  const live = (await client.cards()).find((c) => c.status !== "cancelled")
  let vault: UserVault | undefined
  let cardId: string
  if (live?.vault) {
    // The Card System already has the card of this Vault.
    vault = await client.openVaultAt(live.vault)
    if (!vault)
      throw new WalletError("invariant", "This device cannot derive the vault of the card.")
    cardId = live.cardId
  } else {
    const index = await client.nextVaultIndex()
    vault = await client.existingVault(index)
    let txHash: string
    if (vault) {
      // The Vault landed before the issue call did: find its creation transaction and go on.
      txHash = await client.vaults.creationTxHash(vault)
    } else {
      deps.onStep("vault")
      const created = await client.createAndFundVault(index, input.units)
      vault = created
      txHash = created.txHash
    }
    deps.onStep("issue")
    cardId = (await client.issue(vault, txHash)).cardId
  }
  await client.waitForActiveCard(cardId)
  if (!(await client.cardAdded(vault, cardId))) {
    deps.onStep("add")
    await client.addCard(vault, cardId)
  }
  deps.onStep("register")
  await client.register(vault, input.retainKeys)
  deps.onStep(undefined)
  return true
}

/** Whether a card exists but is not on its Vault yet: the setup must go on, not show the card home. */
export async function setupUnfinished(client: CardClient): Promise<boolean> {
  const live = (await client.cards()).find((c) => c.status !== "cancelled")
  if (!live?.vault) return false
  if (live.status === "issuing") return true
  const vault = await client.openVaultAt(live.vault)
  return vault !== undefined && !(await client.cardAdded(vault, live.cardId))
}
