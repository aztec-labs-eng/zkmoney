/**
 * The scripted path through the card flows: deploy a Vault, fund it, open a session. A Node script (the end-to-end
 * run) calls it with a client built over a real account wallet and PXE, so the run goes through the wallet's code.
 */
import type { CardVault } from "@obsidion/sdk"
import type { CardClient } from "./cardClient"

export interface DeployFundSessionResult {
  vault: CardVault
  deployTxHash: string
  claimTxHash: string
  fundTxHash: string
}

/** Deploys the Vault at `index`, claims it, moves `amount` token base units into it, and opens the Card API session. */
export async function deployFundAndOpenSession(
  client: CardClient,
  opts: { index?: number; amount: bigint },
): Promise<DeployFundSessionResult> {
  const index = opts.index ?? 0
  const { vault, txHash: deployTxHash, claimTxHash } = await client.createVault(index)
  const funded = await client.fund(vault, opts.amount)
  await client.openSession(vault)
  return { vault, deployTxHash, claimTxHash, fundTxHash: funded.txHash }
}
