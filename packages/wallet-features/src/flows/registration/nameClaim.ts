import type { Hex } from "viem"
import {
  claimRefusalReason,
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

export async function requireNameClaim(
  own: {
    nameClaims: Pick<NameClaims, "get" | "put">
    registrations: Pick<RegistrationStore, "apply">
    signup?: Pick<SignupStash, "grantToken">
    page: Pick<Page, "now" | "seconds">
    rules: AskRules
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
    controllerFee?: bigint
  } = {},
): Promise<NameClaimRecord> {
  const store = own.nameClaims
  const cached = await store.get(record.l2Address)
  const usable =
    cached &&
    cached.nameHash?.toLowerCase() === record.nameHash.toLowerCase() &&
    Number(cached.deadline) * 1000 > own.page.now()
      ? cached
      : undefined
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
        accountService.signDomain({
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
