import type { CardClient } from "@obsidion/card"

export type SetupStep = "vault" | "issue" | "add" | "register"

export interface SetupDeps {
  onStep: (step: SetupStep | undefined) => void
}

/**
 * The first card setup: create and fund the Vault in one transaction, ask for the card, add the card to the Vault
 * with its binding and a co-signature, and register the Vault with the Card System.
 */
export async function setUpCard(
  client: CardClient,
  input: { units: bigint; retainKeys: boolean },
  deps: SetupDeps,
): Promise<true> {
  deps.onStep("vault")
  const vault = await client.createAndFundVault(await client.nextVaultIndex(), input.units)
  deps.onStep("issue")
  const { cardId } = await client.issue(vault, vault.txHash)
  await client.waitForActiveCard(cardId)
  deps.onStep("add")
  await client.addCard(vault, cardId)
  deps.onStep("register")
  await client.register(vault, input.retainKeys)
  deps.onStep(undefined)
  return true
}
