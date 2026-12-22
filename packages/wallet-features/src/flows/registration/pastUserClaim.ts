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

export type PastUserListing<P> = { listed: false } | ({ listed: true } & P)

export type PastUserLink = { fragment?: string; linkUnread?: true; spent?: true }

export type PastUserClaim = PastUserListing<{ spent: boolean } & Omit<PastUserLink, "spent">>

export function paylinkFragment(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined
  return new URL(url).hash.slice(1) || undefined
}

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

export async function claimPastUser(
  signature: Hex,
  deps: PastUserClaimDeps,
): Promise<PastUserClaim> {
  const read = pastUserLink(deps.accountService, signature)
  const proven = await proveForAccount(signature, deps)
  if (!proven.listed) return { listed: false }
  const proof = { proof: proven.proof, publicInputs: proven.publicInputs }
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
      if (linkUnread) throw new WalletError("pastUser.linkUnread")
      throw new WalletError("pastUser.alreadyUsed", "This address was already used")
    }
    throw err
  }
}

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
