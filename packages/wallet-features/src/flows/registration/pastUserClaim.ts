import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { Hex } from "viem"
import {
  AccountServiceClient,
  accountServiceRefusal,
  composeWireNameHash,
  deriveBootstrapKey,
  requireTupleField,
  type OnboardingKeys,
  type Page,
} from "@obsidion/front-core/headless"

export interface PastUserProof {
  proof: Hex
  publicInputs: [Hex, Hex, Hex, Hex]
}

/** What the old wallet's signature earned, or `listed: false` when that wallet is not on the past-user list. */
export type PastUserListing<P> = { listed: false } | ({ listed: true } & P)

/**
 * The paylink an old address holds: its `fragment` while the supply lasts, or `linkUnread` when the
 * account service could not be read. `spent` says a proof of the signature was spent before.
 */
export type PastUserLink = { fragment?: string; linkUnread?: true; spent?: true }

/**
 * What a signed-in check earned: `spent` when the signature was spent before, so only the link is
 * new, and the paylink the old address holds.
 */
export type PastUserClaim = PastUserListing<{ spent: boolean } & Omit<PastUserLink, "spent">>

/** A paylink URL's fragment, the part the wallet stashes and claims; undefined for any other text. */
export function paylinkFragment(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined
  return new URL(url).hash.slice(1) || undefined
}

/**
 * The paylink the signer of `signature` holds, the same one each time, read with the plain
 * signature. It spends nothing and never throws: a failed read answers `linkUnread`, and a signer
 * off the list `listed: false`.
 */
export async function pastUserLink(
  accountService: Pick<AccountServiceClient, "pastUserLink">,
  signature: Hex,
): Promise<PastUserListing<PastUserLink>> {
  const answer = await bestEffort(
    "pastUser.linkUnread",
    accountService.pastUserLink({ signature }).catch((err: unknown) => {
      if (accountServiceRefusal(err)?.error === "past_user_not_listed") return "notListed" as const
      throw err
    }),
  )
  if (answer === "notListed") return { listed: false }
  if (!answer) return { listed: true, linkUnread: true }
  const fragment = paylinkFragment(answer.link)
  return {
    listed: true,
    ...(fragment ? { fragment } : {}),
    ...(answer.spent ? { spent: true as const } : {}),
  }
}

export interface PastUserClaimDeps {
  keys: Pick<OnboardingKeys, "secretKey">
  accountService: Pick<AccountServiceClient, "claimPastUser" | "pastUserLink">
  prove(req: {
    signature: Hex
    owner: Hex
  }): Promise<PastUserListing<{ proof: Hex; publicInputs: string[] }>>
}

/** Proves the old wallet's `signature` for this account's bootstrap key. */
async function proveForAccount(
  signature: Hex,
  deps: Pick<PastUserClaimDeps, "keys" | "prove">,
): Promise<PastUserListing<PastUserProof>> {
  const owner = deriveBootstrapKey(deps.keys.secretKey).address.toLowerCase() as Hex
  const proven = await deps.prove({ signature, owner })
  if (!proven.listed) return { listed: false }
  return {
    listed: true,
    proof: proven.proof,
    publicInputs: proven.publicInputs as PastUserProof["publicInputs"],
  }
}

/**
 * Proves the old wallet's `signature` for this account's bootstrap key, fetches the old
 * address's paylink while it proves, and spends the proof for the earned schedule. Resolves `listed: false`, spending
 * nothing, when that wallet is not on the list.
 */
export async function claimPastUser(
  signature: Hex,
  deps: PastUserClaimDeps,
): Promise<PastUserClaim> {
  const read = pastUserLink(deps.accountService, signature)
  const proven = await proveForAccount(signature, deps)
  if (!proven.listed) return { listed: false }
  const proof = { proof: proven.proof, publicInputs: proven.publicInputs }
  // The claim's answer says whether the signature was spent, so the link's `spent` is not kept.
  const linked = await read
  const fragment = linked.listed ? linked.fragment : undefined
  const linkUnread = linked.listed ? linked.linkUnread : undefined
  const link = { ...(fragment ? { fragment } : {}), ...(linkUnread ? { linkUnread } : {}) }
  try {
    await deps.accountService.claimPastUser(proof)
    return { listed: true, spent: false, ...link }
  } catch (err) {
    if (Number(accountServiceRefusal(err)?.status) === 409) {
      if (fragment) return { listed: true, spent: true, fragment }
      // Spent, and the link unread: whether a paylink waits is unknown, so the check fails.
      if (linkUnread) throw new WalletError("pastUser.linkUnread")
      throw new WalletError("pastUser.alreadyUsed", "This address was already used")
    }
    throw err
  }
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
