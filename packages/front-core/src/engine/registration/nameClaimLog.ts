/**
 * The NameClaim cache's one source: the `NameClaimed` entry the Registry logged for an account, which
 * the first sponsored batch subscribes with.
 */
import type { NameClaimRecord, NameClaims } from "../account/nameClaims"
import { readNameClaimLog } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"

/** The subject of a cache write: which account to read the log from, and who to file it under. */
export interface ConfirmedClaimSubject {
  account: string
  tag: string
  l2Address: string
}

/**
 * Cache the `NameClaimed` entry the Registry actually holds, keyed by L2 account, and return the
 * record (null when the Registry logged nothing for the account). Never the domain signer's
 * response: a reissued signature carries a different nonce/deadline than the one on chain, and
 * the cache's whole contract is that every entry is the on-chain artifact.
 */
export async function cacheNameClaimFromLog(
  nameClaims: Pick<NameClaims, "put">,
  publicClient: PublicClient,
  registry: Address,
  subject: ConfirmedClaimSubject,
): Promise<NameClaimRecord | null> {
  const log = await readNameClaimLog(publicClient, registry, subject.account as Address)
  if (!log) return null
  const record: NameClaimRecord = {
    address: subject.l2Address,
    handle: subject.tag,
    nameHash: log.nameHash,
    signature: log.signature,
    nonce: log.nonce,
    deadline: log.deadline,
  }
  await nameClaims.put(record)
  return record
}
