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
  type OpenRegistrationReads,
} from "./openRegistration"
import { hasCustody } from "../../registration/admission"

export type ClaimOver = (
  tag: string,
  keys: OnboardingKeys,
  replaced: PendingRegistrationRecord,
) => Promise<unknown>

export type ChosenNameClaim = (
  session: Session,
  wallet: ObsidionWallet,
  earned: boolean,
  route: RegistrationRoute,
) => ClaimOver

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
  const burns = await session.withdrawals.all()
  const open = openRegistration(session, burns)
  const identity = session.identity.get().value
  if (
    !open?.stage ||
    !identity ||
    open.record.phase !== "awaiting_deposit" ||
    !depositOwed(open.stage) ||
    hasCustody(open.record)
  ) {
    throw new WalletError("registration.nameLocked")
  }
  if (registrationTagConfirmed(session, open.record, burns)) {
    throw new WalletError("registration.nameConfirmed")
  }
  const keys = await collectOnboardingKeys(session, account)
  await claim(tag, keys, open.record)
  await session.page.platform.session.saveIdentity(
    session.page,
    { ...identity, handle: tag, pending: true },
    STAGE_NOTHING,
  )
  await labelSessionPasskey(session, tag)
}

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
