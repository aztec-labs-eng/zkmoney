/**
 * NameClaim retrieval for consumers that need the signed claim itself (the manual registration
 * sweep's `domainAuth`): the device cache when it holds a live matching entry, else a re-request
 * from the claim server. The ledger replays a live claim for the same (device, name, account) and
 * reissues after expiry, so a lost or expired cache entry never strands a funded deposit.
 */

import type { Hex } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  claimRefusalReason,
  nameClaimR,
  signNameClaim,
  withClaimRetry,
  type AccountServiceClient,
  type NameClaimRecord,
  type NameClaims,
  type Page,
  type PendingRegistrationRecord,
  type RegistrationStore,
  type SignupStash,
  type OnboardingKeys,
} from "@obsidion/front-core/headless"
import type { NameClaimResponse } from "@obsidion/core/types"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import type { AskRules } from "../../registration/registrationAsk"
import copy from "../../registration/registrationSweep.copy"
import { rememberReissuedClaim } from "./receivedClaims"

/**
 * A refusal the wait ran out on. Each names a hold that ends by itself, on a name nobody else can
 * claim, so none of them may read as the name being taken.
 */
function selfClearingCode(reason: string | undefined): ErrorCode | undefined {
  switch (reason) {
    case "claim_conflict":
      return "registration.claimConflict"
    case "claim_inflight":
    case "claim_superseded":
      return "registration.claimInflight"
    default:
      return undefined
  }
}

/** The record's claim, from cache or re-requested; a refreshed claim is re-cached for the subscribe leg. */
export async function requireNameClaim(
  own: {
    nameClaims: Pick<NameClaims, "get" | "put">
    registrations: Pick<RegistrationStore, "apply">
    signup?: Pick<SignupStash, "grantToken">
    page: Pick<Page, "now" | "seconds">
    /** This build's registration asks, which a re-issued claim's ticket is read against. */
    rules: AskRules
    /** The account service a claim is re-requested from, as the record's owner. */
    accountService(
      keys: Pick<OnboardingKeys, "secretKey">,
      grantToken?: string,
    ): Pick<AccountServiceClient, "signDomain">
  },
  record: Pick<
    PendingRegistrationRecord,
    "account" | "tag" | "nameHash" | "l2Address" | "fee" | "sipaAddress" | "terms"
  >,
  keys: Pick<OnboardingKeys, "secretKey">,
  opts: {
    onNotice?: (message: string) => void
    /** The controller's immutable fee, which prices a terms-less claim. Undefined when unread. */
    controllerFee?: bigint
  } = {},
): Promise<NameClaimRecord> {
  const store = own.nameClaims
  const cached = await store.get(record.l2Address)
  const live =
    cached &&
    cached.nameHash?.toLowerCase() === record.nameHash.toLowerCase() &&
    Number(cached.deadline) * 1000 > own.page.now()
      ? cached
      : undefined
  // The ClaimFPC's gate admits only a claim whose nonce this wallet picked, so any other is asked
  // again: the claim server reissues a live claim under the nonce the wallet names.
  const usable =
    live &&
    (await nameClaimR(keys.secretKey, AztecAddress.fromStringUnsafe(record.l2Address), {
      nameHash: record.nameHash,
      nonce: BigInt(live.nonce),
    }))
      ? live
      : undefined
  // The account service is asked only when no cached claim can sweep the committed fee: a claim
  // signing that fee prices it, and so does a terms-less one where the controller's own fee is it.
  const pricesRecord =
    usable?.terms?.fee === record.fee ||
    (usable?.terms === undefined &&
      opts.controllerFee !== undefined &&
      opts.controllerFee === BigInt(record.fee))
  if (usable && pricesRecord) {
    return usable
  }

  let fresh: NameClaimResponse
  try {
    const accountService = own.accountService(keys, own.signup?.grantToken(record.tag))
    fresh = await withClaimRetry(
      () =>
        signNameClaim(accountService, keys.secretKey, record.l2Address, {
          nameHash: record.nameHash,
          userAddress: record.account as Hex,
        }),
      {
        onWait: () => opts.onNotice?.(copy.claimWait),
        now: own.page.now,
        seconds: own.page.seconds,
      },
    )
  } catch (err) {
    const waitedOut = selfClearingCode(claimRefusalReason(err))
    if (waitedOut) throw new WalletError(waitedOut, undefined, { cause: err })
    throw new WalletError("registration.claimUnrefreshed", undefined, { cause: err })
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
  rememberReissuedClaim(own.rules, own.registrations, record, fresh)
  return claim
}
