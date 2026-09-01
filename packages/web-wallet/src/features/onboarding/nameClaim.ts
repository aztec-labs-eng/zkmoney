/**
 * NameClaim retrieval for consumers that need the signed claim itself (the manual registration
 * sweep's `domainAuth`): the device cache when it holds a live matching entry, else a re-request
 * from the claim server. The ledger replays a live claim for the same (device, name, account) and
 * reissues after expiry, so a lost or expired cache entry never strands a funded deposit.
 */

import type { Hex } from "viem"
import {
  NameClaimStore,
  type NameClaimRecord,
  type NameClaimResponse,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { accountServiceFor, type OnboardingKeys } from "./oxideOnboarding"

/** The record's claim, from cache or re-requested; a refreshed claim is re-cached for the subscribe leg. */
export async function requireNameClaim(
  record: Pick<PendingRegistrationRecord, "account" | "tag" | "nameHash" | "l2Address">,
  keys: Pick<OnboardingKeys, "secretKey">,
): Promise<NameClaimRecord> {
  const store = NameClaimStore.get()
  const cached = await store.get(record.l2Address)
  if (
    cached &&
    cached.nameHash?.toLowerCase() === record.nameHash.toLowerCase() &&
    Number(cached.deadline) * 1000 > Date.now()
  ) {
    return cached
  }

  let fresh: NameClaimResponse
  try {
    fresh = await accountServiceFor(getConfig(), keys).signDomain({
      nameHash: record.nameHash,
      userAddress: record.account as Hex,
    })
  } catch (err) {
    throw new Error(
      `Couldn't refresh the reservation for this name${
        err instanceof Error ? `: ${err.message}` : ""
      }`,
      { cause: err },
    )
  }
  const claim: NameClaimRecord = {
    address: record.l2Address,
    handle: record.tag,
    nameHash: record.nameHash,
    signature: fresh.signature,
    nonce: fresh.nonce,
    deadline: fresh.deadline,
    ...(fresh.terms ? { terms: { ...fresh.terms } } : {}),
  }
  await store.put(claim)
  return claim
}
