import { accountRotations, type Session } from "@obsidion/front-core"
import { base64UrlToBytes, type BackupAddChoice } from "@obsidion/passkey-web"
import type { Address } from "viem"
import {
  backupFlowDeps,
  sessionRootKey,
  type BackupFlowDeps,
  type BackupFlowFront,
  type BackupFlowInput,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import { upgradeLockNow } from "@obsidion/wallet-features/flows/migration/upgradeLock"
import { backupRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { linkFragmentOf } from "../../ui/screens/activityView"
import { backupAddTracker, backupCreator } from "../identity/backupPasskeyCreation"
import { upgradeRunUnfinished, upgradeStatus } from "../migration/migrationDialog"
import { passkeyDeclined, type BackupAddDeps } from "./backupPasskeyAdd"

/**
 * The add's dependencies for the signed-in session and the account the record names: the session
 * key is the root key, the auth service creates the passkey, and its rotations keep the record.
 * Nothing here reads the account's key list. The add attempt is not reported.
 */
export async function buildBackupAddDeps(input: {
  session: Session
  owner: Address
  choice?: BackupAddChoice
  /** The add's try in this sheet, from 1; the add's report carries it. */
  attempt?: number
}): Promise<BackupAddDeps> {
  const { auth, identity } = input.session
  const { keys } = await sessionRootKey(input.session, await input.session.wallet.ready())
  const { passkeyMap, credentialId } = input.session.device.get()
  const signUpAaguid = credentialId && backupRecordFor(passkeyMap, credentialId)?.prfAaguid
  return {
    owner: input.owner,
    masterKey: () => new Uint8Array(keys.secretKey.toBuffer()),
    create: backupCreator(auth, {
      handle: identity.get().value?.handle,
      owner: input.owner,
      ...(input.choice && { choice: input.choice }),
      ...(signUpAaguid && { signUpAaguid }),
    }),
    track: backupAddTracker(input.choice, input.attempt ?? 1),
    store: accountRotations(input.session),
    upgradeUnfinished: () => {
      const account = identity.get().value?.address
      const lock = upgradeLockNow(input.session.page, account).state
      return upgradeRunUnfinished(upgradeStatus().state, lock)
    },
  }
}

/** The web's pieces of the rotation flow. */
const FRONT: BackupFlowFront = {
  declined: passkeyDeclined,
  linkFragmentOf,
  credentialIdBytes: base64UrlToBytes,
}

/** The rotation flow's dependencies for the session and `owner`, over the web's pieces. */
export function buildBackupFlowDeps(
  input: Omit<BackupFlowInput, "front">,
): Promise<BackupFlowDeps> {
  return backupFlowDeps({ ...input, front: FRONT })
}
