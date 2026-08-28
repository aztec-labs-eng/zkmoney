/**
 * Device-cache writes and retrieval for issued NameClaims. The claim is cached the moment
 * `/domain/sign` returns (`cacheIssuedNameClaim`, wired into the registration deps' signDomain), so
 * its durability never rides on the broadcast leg; `requireNameClaim` is the fallback for a lost or
 * expired entry — the ledger replays a live claim for the same (device, name, account) and reissues
 * after expiry, so a funded deposit is never stranded on a cache miss.
 */

import type { Hex } from "viem"
import {
  NameClaimStore,
  type NameClaimRecord,
  type NameClaimResponse,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"

export type SignDomain = (req: { nameHash: Hex; userAddress: Hex }) => Promise<NameClaimResponse>

/** Who the claim is filed under: the L2 account key plus the display fields the record carries. */
export interface IssuedClaimSubject {
  /** L2 account address — the store key. */
  address: string
  handle: string
  nameHash: string
}

/** Cache a just-issued claim (terms included) and return the stored record. */
export async function cacheIssuedNameClaim(
  subject: IssuedClaimSubject,
  claim: NameClaimResponse,
): Promise<NameClaimRecord> {
  const record: NameClaimRecord = {
    address: subject.address,
    handle: subject.handle,
    nameHash: subject.nameHash,
    signature: claim.signature,
    nonce: claim.nonce,
    deadline: claim.deadline,
    ...(claim.terms ? { terms: { ...claim.terms } } : {}),
  }
  await NameClaimStore.get().put(record)
  return record
}

/** The record's claim, from cache or re-requested via `signDomain`; a refreshed claim is re-cached. */
export async function requireNameClaim(
  record: Pick<PendingRegistrationRecord, "account" | "tag" | "nameHash" | "l2Address">,
  signDomain: SignDomain,
): Promise<NameClaimRecord> {
  const cached = await NameClaimStore.get().get(record.l2Address)
  if (
    cached &&
    cached.nameHash?.toLowerCase() === record.nameHash.toLowerCase() &&
    Number(cached.deadline) * 1000 > Date.now()
  ) {
    return cached
  }

  let fresh: NameClaimResponse
  try {
    fresh = await signDomain({ nameHash: record.nameHash, userAddress: record.account as Hex })
  } catch (err) {
    throw new Error(
      `Couldn't refresh the reservation for this name${
        err instanceof Error ? `: ${err.message}` : ""
      }`,
      { cause: err },
    )
  }
  return cacheIssuedNameClaim(
    { address: record.l2Address, handle: record.tag, nameHash: record.nameHash },
    fresh,
  )
}
