import { WalletError } from "@obsidion/core/errors"
import {
  collectOnboardingKeys,
  startMovingIdentity,
  type PendingRegistrationRecord,
  type Service,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import type { ObsidionAccount } from "@obsidion/sdk"
import { expectsEarned } from "../../registration/admission"
import type { AskRules } from "../../registration/registrationAsk"
import type { BackupAddChoice } from "../identity/backupPasskeyTerms"
import { sameAddress } from "../identity/movedAccount"
import { claimTag } from "../onboarding/oxideOnboarding"
import type { SignupBackupFront, SignupSession } from "../onboarding/signupFlow"
import type { SignupPasskey } from "../onboarding/signupTransition"
import { replaceableRecord } from "./chooseOwnName"
import {
  openRegistration,
  registrationTagConfirmed,
  type OpenRegistration,
} from "./openRegistration"

/** The session a backup over a claim runs in. */
export type BackupOverClaimSession = SignupSession & { account: Service<ObsidionAccount> | null }

/**
 * What the open registration's backup row offers: `add` while the tag can still change, so its
 * address was never shown or broadcast, and `later` once it was, when only an active account adds
 * one. Nothing while the registration is unread.
 */
export function selectBackupOverClaim(
  open: OpenRegistration | null,
  tagConfirmed: boolean,
): "add" | "later" | undefined {
  if (!open?.record || open.stage === undefined) return undefined
  return replaceableRecord(open) && !tagConfirmed ? "add" : "later"
}

/**
 * Adds a backup passkey to the account of a claimed tag whose address was never shown: the account
 * moves to the two-key set, and the tag is claimed again at the new address over the open record.
 */
export async function addBackupOverClaim(
  session: BackupOverClaimSession,
  backup: SignupBackupFront,
  rules: AskRules,
  input: { choice?: BackupAddChoice; attempt: number; signal: AbortSignal },
): Promise<SignupPasskey> {
  // Read once the withdrawals load: a ticket's burn may already fund this address.
  const burns = await session.withdrawals.all()
  const record = replaceableRecord(openRegistration(session, burns))
  const identity = session.identity.get().value
  if (!identity || !record || registrationTagConfirmed(session, record, burns))
    throw new WalletError("registration.nameLocked")
  if (!session.account) throw new WalletError("wallet.notReady")
  const keys = await collectOnboardingKeys(session, await session.account.ready(input.signal))
  const added = await backup.add({
    session,
    keys,
    tag: record.tag,
    ...(input.choice && { choice: input.choice }),
    attempt: input.attempt,
    signal: input.signal,
  })
  await claimOver(added.session, rules, added.account, record, identity)
  return added.passkey
}

/**
 * Whether `account` left the open record's address for a two-key set whose backup this device made:
 * a backup over a claim whose claim did not land.
 */
export function backupOverClaimOwed(
  session: Pick<SignupSession, "device" | "page">,
  open: OpenRegistration,
  account: ObsidionAccount,
): boolean {
  const address = account.getAddress().toString()
  const { passkeyMap } = session.device.get()
  const record = replaceableRecord(open)
  return (
    record !== undefined &&
    !sameAddress(address, record.l2Address) &&
    session.page.platform.identityMap.accountBackupFor(
      passkeyMap,
      session.page.config.rpId,
      address,
    ) !== undefined
  )
}

/** Claims the record's tag again for `account`; the identity moves to its address with the record. */
export async function claimOver(
  session: SignupSession,
  rules: AskRules,
  account: ObsidionAccount,
  record: PendingRegistrationRecord,
  identity: WalletIdentity,
): Promise<void> {
  const [wallet, keys] = await Promise.all([
    session.wallet.ready(),
    collectOnboardingKeys(session, account),
  ])
  await claimTag(
    rules,
    session,
    record.tag,
    keys,
    session.page.config,
    wallet,
    undefined,
    expectsEarned(record),
    undefined,
    record,
    null,
    undefined,
    record.route,
    startMovingIdentity(session, identity),
  )
}
