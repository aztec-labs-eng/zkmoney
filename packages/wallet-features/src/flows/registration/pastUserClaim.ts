import type { Hex } from "viem"
import {
  AccountServiceClient,
  AccountServiceError,
  composeWireNameHash,
  deriveBootstrapKey,
  requireTupleField,
  type OnboardingKeys,
  type Page,
} from "@obsidion/front-core/headless"

export class PastUserAlreadyUsedError extends Error {}
export class PastUserNameTakenError extends Error {}

export interface PastUserProof {
  proof: Hex
  publicInputs: [Hex, Hex, Hex, Hex]
}

/** A proof made from the old wallet's signature, or `listed: false` when that wallet is not on the past-user list. */
export type PastUserListing<P> = { listed: false } | ({ listed: true } & P)

export interface PastUserClaimDeps {
  keys: Pick<OnboardingKeys, "secretKey">
  accountService: Pick<AccountServiceClient, "claimPastUser">
  prove(req: {
    signature: Hex
    owner: Hex
  }): Promise<PastUserListing<{ proof: Hex; publicInputs: string[] }>>
}

/**
 * Proves the old wallet's `signature` for this account's bootstrap key and spends it for the earned schedule.
 * Resolves false, spending nothing, when that wallet is not on the list.
 */
export async function claimPastUser(signature: Hex, deps: PastUserClaimDeps): Promise<boolean> {
  const owner = deriveBootstrapKey(deps.keys.secretKey).address.toLowerCase() as Hex
  const proven = await deps.prove({ signature, owner })
  if (!proven.listed) return false
  const { proof, publicInputs } = proven
  try {
    await deps.accountService.claimPastUser({
      proof,
      publicInputs: publicInputs as [Hex, Hex, Hex, Hex],
    })
  } catch (err) {
    if (err instanceof AccountServiceError && err.status === 409) {
      throw new PastUserAlreadyUsedError("This address was already used")
    }
    throw err
  }
  return true
}

/**
 * Spends an owner-less proof for a grant that holds `tag` at the free price until the claim spends it.
 * Returns the grant token. A taken name is refused before the proof burns, so the proof can try another.
 */
export async function grantPastUser(
  { config, chain }: Pick<Page, "config" | "chain">,
  proven: PastUserProof,
  tag: string,
): Promise<string> {
  const tuple = await chain.oxideTuple.read()
  const nameHash = composeWireNameHash(tag, requireTupleField(tuple, "ensDomain"))
  try {
    const client = new AccountServiceClient(config.accountServiceUrl, { readOnly: true })
    const { grantToken } = await client.pastUserGrant({
      proof: proven.proof,
      publicInputs: proven.publicInputs,
      nameHash,
    })
    return grantToken
  } catch (err) {
    if (err instanceof AccountServiceError && err.status === 409) {
      const code = (err.body as { error?: string } | undefined)?.error
      if (code === "past_user_claimed") {
        throw new PastUserAlreadyUsedError("This address was already used")
      }
      throw new PastUserNameTakenError("That tag was just taken. Choose another.")
    }
    throw err
  }
}
