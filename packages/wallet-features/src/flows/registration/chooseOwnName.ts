import {
  collectOnboardingKeys,
  depositOwed,
  type KeyedSession,
  type Page,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationRoute,
  type Session,
  type OnboardingKeys,
  STAGE_NOTHING,
} from "@obsidion/front-core/headless"
import { WalletError, bestEffort } from "@obsidion/core/errors"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import {
  openRegistration,
  registrationTagConfirmed,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "./openRegistration"
import { hasCustody } from "../../registration/admission"

/** Claims `tag` over `replaced`, at a new address. */
export type ClaimOver = (
  tag: string,
  keys: OnboardingKeys,
  replaced: PendingRegistrationRecord,
) => Promise<unknown>

/** Builds the session's claim on a chosen name; onboarding supplies it. */
export type ChosenNameClaim = (
  session: Session,
  wallet: ObsidionWallet,
  earned: boolean,
  route: RegistrationRoute,
) => ClaimOver

/** The open record a new claim may replace: its deposit is owed, and nothing holds funds there. */
export function replaceableRecord(
  open: OpenRegistration | null,
): PendingRegistrationRecord | undefined {
  if (!open?.stage || open.record.phase !== "awaiting_deposit") return undefined
  return depositOwed(open.stage) && !hasCustody(open.record) ? open.record : undefined
}

/** Replaces the registration still owed its deposit with a claim on `tag`, at a new address. */
export async function chooseOwnName(
  session: OpenRegistrationReads &
    KeyedSession &
    Pick<Session, "database" | "identity"> & {
      page: Session["page"] & Pick<Page, "config" | "platform">
      device: ReadonlyStore<{ credentialId?: string | null; passkeyMap: string | null }>
    },
  tag: string,
  account: ObsidionAccount,
  claim: ClaimOver,
): Promise<void> {
  // Read once the withdrawals load: a ticket's burn may already fund this address.
  const burns = await session.withdrawals.all()
  const open = openRegistration(session, burns)
  const identity = session.identity.get().value
  const record = replaceableRecord(open)
  if (!identity || !record) throw new WalletError("registration.nameLocked")
  if (registrationTagConfirmed(session, record, burns)) {
    throw new WalletError("registration.nameConfirmed")
  }
  const keys = await collectOnboardingKeys(session, account)
  await claim(tag, keys, record)
  await session.page.platform.session.saveIdentity(
    session.page,
    { ...identity, handle: tag, pending: true },
    STAGE_NOTHING,
  )
  await labelSessionPasskey(session, tag)
}

/** Asks the session passkey's manager to show `tag`, and remembers it as the passkey's tag. */
export async function labelSessionPasskey(
  session: Pick<Session, "database"> & {
    page: Pick<Page, "config" | "platform">
    device: ReadonlyStore<{ credentialId?: string | null; passkeyMap: string | null }>
  },
  tag: string,
): Promise<void> {
  const { platform } = session.page
  console.info("[passkey] renaming the passkey to", tag)
  const { credentialId, passkeyMap } = session.device.get()
  if (!credentialId) {
    console.warn("[passkey] rename skipped: no active credential")
    return
  }
  const { rpId } = session.page.config
  const userHandle = platform.identityMap.userHandleFor(passkeyMap, rpId, credentialId)
  if (userHandle) platform.passkey.rename(rpId, userHandle, tag)
  else console.warn("[passkey] rename skipped: no user handle stored for this passkey")
  await bestEffort(
    "unknown",
    platform.identityMap.rememberUsertag(session.database, rpId, credentialId, tag),
  )
}
