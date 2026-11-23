/** The registration domain's input on this page, which `openPage` builds once and hangs on the page. */
import {
  createOxideL1Reader,
  currentRegistration,
  deriveBootstrapKey,
  isRegistrationEscalated,
  loadRecords,
  MAX_PASSKEY_CANDIDATES,
  rerootPending,
  resolveOxideIdentity,
  selectPendingEntry,
  selectSipaDeposit,
  task,
  valueOf,
  within,
  type Session,
} from "@obsidion/front-core"
import { l1PublicClient } from "../config/oxideTuple"
import { rotationView, savedRotations } from "../features/backupPasskey/backupRotations"
import { signInDeps } from "../features/identity/signInDeps"
import { admissionRules } from "../features/registration/askRules"
import { generationAddresses } from "../features/registration/generationAddresses"
import { readRegistrationStage } from "../features/registration/openRegistration"
import { loadOxideGenerations } from "../features/registration/oxideGenerations"
import { unlockedSessionKeys } from "../features/registration/registrationResume"
import type { RegistrationDeps } from "@obsidion/wallet-features/registration/registrationTasks"
import { saveIdentity } from "../session/account"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { stillCommitted } from "../session/stillCommitted"

/** The session this front runs the moved-account catch-up over. */
type CatchUpSession = Pick<
  Session,
  | "auth"
  | "device"
  | "database"
  | "namespace"
  | "page"
  | "identity"
  | "backupRotations"
  | "accountRecord"
  | "sessionLock"
>

/**
 * What the registration domain runs of front-core, which Hermes cannot load, and of this front:
 * its build's asks, its chain reads and its session's writes.
 */
export function pageRegistrationDeps(): RegistrationDeps {
  return {
    ...admissionRules,
    task,
    within,
    loadRecords,
    currentRegistration,
    isRegistrationEscalated,
    selectPendingEntry,
    selectSipaDeposit,
    valueOf,
    readRegistrationStage,
    catchUp: {
      task,
      deriveBootstrapKey,
      resolveOxideIdentity,
      rerootPending,
      sessionKeys: unlockedSessionKeys,
      generations: loadOxideGenerations,
      readAuthKeys: (page, account) =>
        createOxideL1Reader(l1PublicClient(page.config)).readAuthKeysCounted(
          account,
          MAX_PASSKEY_CANDIDATES,
        ),
      generationAddresses,
      savedRotations: (session) => savedRotations(rotationView(session).get()),
      stillCommitted,
      signInDeps,
      applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
      saveIdentity,
      reload: reloadIfSessionSwitched,
    },
  }
}

declare module "@obsidion/wallet-features/registration/registrationTasks" {
  interface RegistrationTerms {
    session: CatchUpSession
  }
}
