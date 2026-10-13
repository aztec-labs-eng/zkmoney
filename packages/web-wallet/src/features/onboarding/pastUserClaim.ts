import type { Hex } from "viem"
import { AccountServiceError, deriveBootstrapKey } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { accountServiceFor, collectOnboardingKeys } from "./oxideOnboarding"
import { provePastUser } from "./pastUserProver"

export class PastUserAlreadyUsedError extends Error {}

/** Proves the old wallet's `signature` for this account's bootstrap key and spends it for the earned schedule. */
export async function claimPastUser(account: ObsidionAccount, signature: Hex): Promise<void> {
  const keys = await collectOnboardingKeys(account)
  const owner = deriveBootstrapKey(keys.secretKey).address.toLowerCase() as Hex
  const { proof, publicInputs } = await provePastUser({ signature, owner })
  try {
    await accountServiceFor(getConfig(), keys).claimPastUser({
      proof,
      publicInputs: publicInputs as [Hex, Hex, Hex, Hex],
    })
  } catch (err) {
    if (err instanceof AccountServiceError && err.status === 409) {
      throw new PastUserAlreadyUsedError("This address was already used")
    }
    throw err
  }
}
