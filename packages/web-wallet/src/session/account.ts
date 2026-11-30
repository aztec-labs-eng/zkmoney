import {
  stageIdentity,
  type IdentityView,
  type WalletIdentity,
  type Session,
  type Write,
} from "@obsidion/front-core"
import { bestEffort } from "@obsidion/core/errors"
import { hasOpeningBreadcrumb, rememberUsertag } from "../platform/auth/WebPasskeyIdentityMap"
import { activeNamespace } from "./session"

export { collectOnboardingKeys, sessionOwnsAccount } from "@obsidion/front-core"

/** Where the page's identity writes go: the committed account's namespace. */
type IdentityPage = Pick<Session["page"], "database" | "device" | "config">

/**
 * Saves the committed account's identity, whose session may not be open yet, then the passkey
 * hint; a caller about to enter the wallet or leave the page awaits it. It rejects when the
 * identity could not be saved, and saves none once a sign-out left no committed account. Settled
 * tags only reach the hint: a pending claim can still lose the name race, and a nameless save must
 * not disturb a hint from an earlier claim. `stillOwns` reaches the hint's write: a sign-in that
 * ended while the map write waited leaves it unwritten. `stage` writes in the identity's
 * transaction, on the committed namespace's database, so both commit or neither does.
 */
export async function saveIdentity(
  page: IdentityPage,
  identity: WalletIdentity,
  stillOwns?: () => boolean,
  stage?: (w: Write) => Promise<void>,
): Promise<void> {
  const { database, device, config } = page
  await database.write(async (w) => {
    const committed = activeNamespace(device)
    if (committed.id === null) return
    stageIdentity(w, committed.prefix, identity)
    await stage?.(w.scoped(committed.prefix))
  })
  const { credentialId } = device.get()
  const handle = identity.handle
  if (identity.pending || !handle || !credentialId) return
  await bestEffort(
    "unknown",
    rememberUsertag(database, config.rpId, credentialId, handle, stillOwns),
  )
}

/**
 * The wallet-route gate: entering the wallet needs BOTH the passkey breadcrumb (created before
 * entry) and the identity record. Nameless is fine: the record marks a completed entry, while a
 * missing one means onboarding died before completion. An identity without the breadcrumb is a
 * stale record (the account key is gone), so not onboarded. A passkey deleted at the AUTHENTICATOR
 * leaves both intact and is locally undetectable: it surfaces as an assertion failure on /enter.
 * Undefined while the identity is unloaded or cannot be read: unknown, never onboarding.
 */
export function enteredIdentity(
  identity: IdentityView,
  passkeyMap: string | null,
  rpId: string,
): WalletIdentity | null | undefined {
  if (!hasOpeningBreadcrumb(passkeyMap, rpId)) return null
  return identity.loaded && !identity.failed ? identity.value : undefined
}
