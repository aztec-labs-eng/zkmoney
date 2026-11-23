/**
 * What the identity domain runs of front-core, the SDK and the front it runs in. It loads none of
 * them: Hermes cannot load front-core or the SDK, and the session holder, storage, the passkey
 * policy and telemetry are each front's own. A front builds one at its composition point and hands
 * it over on its page.
 */
import type { CeremonyGateDeps } from "./ceremonyGate"
import type { LogoutDeps } from "./logout"
import type { MovedAccountDeps } from "./movedAccount"
import type { AdoptionDeps } from "./passkeyAccount"

export interface IdentityDeps
  extends CeremonyGateDeps,
    LogoutDeps,
    MovedAccountDeps,
    AdoptionDeps {}
