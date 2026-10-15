/**
 * A tag change is a second passkey and a second account, funded from the first: the new tag's
 * passkey derives its own master secret, so the claim server sees a fresh subject and the old name
 * stays registered to the old account. This mints that account from the current session, which
 * stays committed: the passkey (named after the tag), the account, its recovery record, and its
 * registration claim, SIPA and broadcast under the new account's own storage id. The funding batch
 * and the switch are the caller's.
 *
 * A cancelled or failed claim leaves an orphan passkey and no record.
 */
import type { NameClaimResponse, RegistrationSchedule } from "@obsidion/core/types"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { storageIdFromSecret } from "../../platform/storage/activeStorage"
import { oweRegistrationBroadcast } from "../broadcasts/broadcasts"
import { claimTag, onboardingKeysFor, type OnboardingKeys } from "./oxideOnboarding"
import { registrationScope } from "./registrationScope"
import { loadRegistrationTerms, signedSchedule } from "./registrationTerms"

/** How the sheet got the tag; the earned routes require the claim to be priced for the new subject. */
export type TagChangeRoute = "pay" | "invite" | "past-user"

export interface TagChangeAccount {
  keys: OnboardingKeys
  credentialId: string
  pubkey: string
  authenticatorType?: "platform" | "security-key"
  storageId: string
  l2Address: string
  record: PendingRegistrationRecord
  sipaAddress: string
  claim: NameClaimResponse
  /** What the funding batch burns against; undefined when the claim carried no signed schedule. */
  schedule: RegistrationSchedule | undefined
}

export async function mintTagChangeAccount(
  tag: string,
  route: TagChangeRoute,
  wallet: ObsidionWallet,
  onStatus?: (status: string) => void,
  /** Runs once the new keys exist and before the claim: the earned routes' entitlement carry. */
  beforeClaim?: (keys: OnboardingKeys) => Promise<void>,
): Promise<TagChangeAccount> {
  const config = getConfig()
  const auth = getAuthService()
  const created = await auth.createPasskey(tag, onStatus)
  const account = await wallet.createObsidionAccount(created.secretKey, created.authProvider)
  const l2Address = account.getAddress().toString()
  onStatus?.("Securing recovery info...")
  await auth.recordRecoveryMetadata({
    credentialId: created.credentialId,
    pubkey: created.pubkey,
    l2Address,
    prfSlot: created.prfSlot,
    prfAaguid: created.prfAaguid,
    isMskRoot: true,
    authenticatorType: created.authenticatorType,
    transports: created.transports,
  })
  const keys = await onboardingKeysFor(account, created.secretKey, created.authProvider)
  const storageId = await storageIdFromSecret(new Uint8Array(created.secretKey.toBuffer()))
  const scope = await registrationScope(storageId, created.credentialId)
  await beforeClaim?.(keys)
  onStatus?.("Claiming your new tag...")
  const outcome = await claimTag(
    tag,
    keys,
    config,
    wallet,
    undefined,
    route !== "pay",
    undefined,
    undefined,
    null,
    scope,
  )
  // A fresh key owns no name, so the session can only end owing a deposit.
  if (outcome.kind !== "pending") throw new Error(`@${tag} is already registered to the new key`)
  const record = scope.pendingStore.get(outcome.oxideAccount)
  if (!record) throw new Error(`no registration record for @${tag}`)
  // The broadcast's subscribe leg reads the claim here: the name is not on the Registry yet.
  await scope.nameClaims.put({
    address: l2Address,
    handle: tag,
    nameHash: record.nameHash,
    signature: outcome.claim.signature,
    nonce: outcome.claim.nonce,
    deadline: outcome.claim.deadline,
    terms: outcome.claim.terms,
  })
  // Owed under the new account: the ledger sends it once that session is the active one.
  await oweRegistrationBroadcast(record, { scope: storageId })
  return {
    keys,
    credentialId: created.credentialId,
    pubkey: created.pubkey,
    authenticatorType: created.authenticatorType,
    storageId,
    l2Address,
    record,
    sipaAddress: record.sipaAddress,
    claim: outcome.claim,
    schedule: signedSchedule(loadRegistrationTerms(record.account, tag)),
  }
}
