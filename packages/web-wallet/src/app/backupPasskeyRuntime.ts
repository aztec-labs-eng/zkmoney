import { accountRotations, sealMasterKey, type Session } from "@obsidion/front-core"
import {
  base64UrlToBytes,
  isPasskeyCancelled,
  runBackupPasskeyCreation,
  runExistingBackupAssertion,
  type BackupAddChoice,
  type BackupPasskeyCreation,
  type ExistingBackupPasskey,
} from "@obsidion/passkey-web"
import { backupPointerEntry } from "@obsidion/sdk"
import type { Address } from "viem"
import {
  backupFlowDeps,
  sessionRootKey,
  type BackupFlowDeps,
  type BackupFlowFront,
  type BackupFlowInput,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import type { BackupAddDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import { trackBackupPasskeyAdd } from "../lib/backupPasskeyTelemetry"
import { ceremonyClock } from "../platform/auth/ceremonyClock"
import { backupRecordFor } from "../platform/auth/WebPasskeyIdentityMap"
import { upgradeLockNow } from "@obsidion/wallet-features/flows/migration/upgradeLock"
import type { ReadonlyStore } from "@obsidion/front-core"
import {
  upgradeRunUnfinished,
  type UpgradeStatus,
} from "@obsidion/wallet-features/migration/upgradeState"
import { linkFragmentOf } from "../ui/parts/activityView"
import { handOffAccount } from "../session/session"

/** Whether the user closed the passkey prompt or let it time out. */
export function passkeyDeclined(error: unknown): boolean {
  try {
    return isPasskeyCancelled(error)
  } catch {
    // An error whose fields throw when read is still a failure.
    return false
  }
}

/**
 * The name the backup passkey is created under: the account's tag, or a short form of the owner
 * for an identity without one. Either fits the user handle's name budget.
 */
export function backupUserName(handle: string | undefined, owner: Address): string {
  return handle || `${owner.slice(0, 6)}…${owner.slice(-4)}`
}

/**
 * Creates a backup passkey named `userName` through the auth service, hands it to `save` and
 * reports the attempt once `save` settles.
 */
export const backupCreate =
  (
    session: Pick<Session, "auth" | "page">,
    input: { userName: string; attempt: number; choice?: BackupAddChoice; signUpAaguid?: string },
  ) =>
  <T>(save: (creation: BackupPasskeyCreation) => Promise<T>, signal?: AbortSignal): Promise<T> =>
    trackBackupPasskeyAdd(
      session.page.analytics,
      ceremonyClock(session.page),
      session.page.dialogs.passkeyRequest,
      async (ceremony, observe) =>
        save(
          await session.auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
            userName: input.userName,
            observe,
            ...(input.choice ? { choice: input.choice } : {}),
            ...(input.signUpAaguid ? { signUpAaguid: input.signUpAaguid } : {}),
            ...(signal ? { signal } : {}),
          }),
        ),
      { choice: input.choice ?? "none", attempt: input.attempt > 1 ? "2+" : "1" },
    )

/**
 * Picks a backup passkey `tag`'s account already has, other than `signUpCredentialId`, through
 * the auth service, hands it to `save` and reports the pick once `save` settles.
 */
export const existingBackupPick =
  (
    session: Pick<Session, "auth" | "page">,
    input: { signUpCredentialId: string; tag: string; attempt: number },
  ) =>
  <T>(save: (picked: ExistingBackupPasskey) => Promise<T>, signal?: AbortSignal): Promise<T> =>
    trackBackupPasskeyAdd(
      session.page.analytics,
      ceremonyClock(session.page),
      session.page.dialogs.passkeyRequest,
      async (ceremony, observe) =>
        save(
          await session.auth.pickExistingBackup(runExistingBackupAssertion, ceremony, {
            signUpCredentialId: input.signUpCredentialId,
            tag: input.tag,
            observe,
            ...(signal ? { signal } : {}),
          }),
        ),
      { choice: "existing", attempt: input.attempt > 1 ? "2+" : "1" },
    )

/**
 * The add's dependencies for the signed-in session and the account the record names: the session
 * key is the root key, the auth service creates the passkey under the add's report, and its
 * rotations keep the record. Nothing here reads the account's key list.
 */
export async function buildBackupAddDeps(input: {
  session: Session
  owner: Address
  choice?: BackupAddChoice
  /** The add's try in this sheet, from 1; the add's report carries it. */
  attempt?: number
  /** Where the account's upgrade stands, read when the add starts. */
  upgrade: Pick<ReadonlyStore<UpgradeStatus>, "get">
}): Promise<BackupAddDeps> {
  const { identity } = input.session
  const { keys } = await sessionRootKey(input.session, await input.session.wallet.ready())
  const { passkeyMap, credentialId } = input.session.device.get()
  const signUpAaguid = credentialId && backupRecordFor(passkeyMap, credentialId)?.prfAaguid
  return {
    owner: input.owner,
    masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
    create: backupCreate(input.session, {
      userName: backupUserName(identity.get().value?.handle, input.owner),
      attempt: input.attempt ?? 1,
      ...(input.choice && { choice: input.choice }),
      ...(signUpAaguid && { signUpAaguid }),
    }),
    passkey: input.session.page.platform.passkey,
    store: accountRotations(input.session),
    seal: sealMasterKey,
    sealPointer: backupPointerEntry,
    upgradeUnfinished: () => {
      const account = identity.get().value?.address
      const lock = upgradeLockNow(input.session, account).state
      return upgradeRunUnfinished(input.upgrade.get().state, lock)
    },
    now: input.session.page.now,
  }
}

/** The web's pieces of the rotation flow. */
const FRONT: BackupFlowFront = {
  declined: passkeyDeclined,
  linkFragmentOf,
  credentialIdBytes: base64UrlToBytes,
}

/**
 * The rotation flow's dependencies for the session and `owner`, over the web's pieces: the re-root
 * hands the page the two-key account.
 */
export function buildBackupFlowDeps(
  input: Omit<BackupFlowInput, "front" | "switchAccount">,
): Promise<BackupFlowDeps> {
  const { session } = input
  return backupFlowDeps({
    ...input,
    switchAccount: (account) => handOffAccount(session, account),
    front: FRONT,
  })
}
