import { WalletError } from "@obsidion/core/errors"
import type { Hex } from "viem"
import {
  AccountServiceClient,
  accountServiceRefusal,
  composeWireNameHash,
  deriveBootstrapKey,
  requireTupleField,
  type OnboardingKeys,
  type PastUserClaimRequest,
  type Page,
} from "@obsidion/front-core/headless"

export type PastUserProof = PastUserClaimRequest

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
      publicInputs: publicInputs as PastUserProof["publicInputs"],
    })
  } catch (err) {
    if (Number(accountServiceRefusal(err)?.status) === 409) {
      throw new WalletError("pastUser.alreadyUsed", "This address was already used")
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
    const refusal = accountServiceRefusal(err)
    if (Number(refusal?.status) === 409) {
      if (refusal?.error === "past_user_claimed") {
        throw new WalletError("pastUser.alreadyUsed", "This address was already used")
      }
      throw new WalletError("pastUser.nameTaken")
    }
    throw err
  }
}
