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

type IdentityPage = Pick<Session["page"], "database" | "device" | "config">

export async function saveIdentity(
  page: IdentityPage,
  identity: WalletIdentity,
  stage: (w: Write) => Promise<void>,
  stillOwns?: () => boolean,
): Promise<void> {
  const { database, device, config } = page
  await database.write(async (w) => {
    const committed = activeNamespace(device)
    if (committed.id === null) return
    stageIdentity(w, committed.prefix, identity)
    await stage(w.scoped(committed.prefix))
  })
  const { credentialId } = device.get()
  const handle = identity.handle
  if (identity.pending || !handle || !credentialId) return
  await bestEffort(
    "unknown",
    rememberUsertag(database, config.rpId, credentialId, handle, stillOwns),
  )
}

export function enteredIdentity(
  identity: IdentityView,
  passkeyMap: string | null,
  rpId: string,
): WalletIdentity | null | undefined {
  if (!hasOpeningBreadcrumb(passkeyMap, rpId)) return null
  return identity.loaded && !identity.failed ? identity.value : undefined
}
