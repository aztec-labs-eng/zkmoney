import {
  depositOwed,
  type PendingRegistrationRecord,
  type RegistrationRoute,
} from "@obsidion/front-core"
import { base64UrlToBytes, renamePasskey } from "@obsidion/passkey-web"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { rememberUsertag, userHandleFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { getActiveCredentialId } from "../../platform/storage/activeStorage"
import {
  collectOnboardingKeys,
  loadWalletIdentity,
  saveWalletIdentity,
  type OnboardingKeys,
} from "../../session/account"
import type { Session } from "../../session/session"
import {
  openRegistration,
  registrationTagConfirmed,
  type RegistrationReads,
} from "./openRegistration"
import { hasCustody } from "./webRegistration"

/** Claims `tag` over `replaced`, at a new address. */
export type ClaimOver = (
  tag: string,
  keys: OnboardingKeys,
  replaced: PendingRegistrationRecord,
) => Promise<unknown>

/** Builds the session's claim on a chosen name; onboarding supplies it. */
export type ChosenNameClaim = (
  own: Session,
  wallet: ObsidionWallet,
  earned: boolean,
  route: RegistrationRoute,
) => ClaimOver

/** Replaces the registration still owed its deposit with a claim on `tag`, at a new address. */
export async function chooseOwnName(
  own: RegistrationReads & Pick<Session, "database">,
  tag: string,
  account: ObsidionAccount,
  claim: ClaimOver,
): Promise<void> {
  // Read once the withdrawals load: a ticket's burn may already fund this address.
  const burns = await own.withdrawals.all()
  const open = openRegistration(own, burns)
  const identity = loadWalletIdentity()
  if (
    !open?.stage ||
    !identity ||
    open.record.phase !== "awaiting_deposit" ||
    !depositOwed(open.stage) ||
    hasCustody(open.record)
  ) {
    throw new Error("Your first deposit has reached your address, so your name cannot change here.")
  }
  if (registrationTagConfirmed(own, open.record, burns)) {
    throw new Error("Your name is confirmed and cannot change during registration.")
  }
  const keys = await collectOnboardingKeys(account)
  await claim(tag, keys, open.record)
  await saveWalletIdentity({ ...identity, handle: tag, pending: true })
  console.info("[passkey] renaming the passkey to", tag)
  const credentialId = getActiveCredentialId()
  if (!credentialId) {
    console.warn("[passkey] rename skipped: no active credential")
    return
  }
  const { rpId } = getConfig()
  const userHandle = userHandleFor(rpId, credentialId)
  if (userHandle) renamePasskey(rpId, base64UrlToBytes(userHandle), tag)
  else console.warn("[passkey] rename skipped: no user handle stored for this passkey")
  await rememberUsertag(own.database, rpId, credentialId, tag).catch(() => {})
}
