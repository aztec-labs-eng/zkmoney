import { accountRotations, type Session } from "@obsidion/front-core"
import {
  base64UrlToBytes,
  isPasskeyCancelled,
  runBackupPasskeyCreation,
  type BackupAddChoice,
} from "@obsidion/passkey-web"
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
  const { auth, identity } = input.session
  const { keys } = await sessionRootKey(input.session, await input.session.wallet.ready())
  const userName = backupUserName(identity.get().value?.handle, input.owner)
  const { passkeyMap, credentialId } = input.session.device.get()
  const signUpAaguid = credentialId && backupRecordFor(passkeyMap, credentialId)?.prfAaguid
  return {
    owner: input.owner,
    masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
    create: (save, signal) =>
      trackBackupPasskeyAdd(
        input.session.page.analytics,
        async (ceremony, observe) =>
          save(
            await auth.createBackupPasskey(runBackupPasskeyCreation, ceremony, {
              userName,
              observe,
              ...(input.choice ? { choice: input.choice } : {}),
              ...(signUpAaguid ? { signUpAaguid } : {}),
              ...(signal ? { signal } : {}),
            }),
          ),
        {
          choice: input.choice ?? "none",
          attempt: (input.attempt ?? 1) > 1 ? "2+" : "1",
        },
      ),
    passkey: input.session.page.platform.passkey,
    store: accountRotations(input.session),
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
