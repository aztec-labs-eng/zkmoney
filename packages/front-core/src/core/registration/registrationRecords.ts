/**
 * A session's registrations as every front's Tasks read them: the loaded records, whether one has
 * custody of funds, and the close that retracts the identity a lost name presents.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Database } from "../../engine/store/database"
import {
  stageIdentity,
  type IdentityView,
  type WalletIdentity,
} from "../../engine/account/identity"
import type { PendingRegistrationRecord } from "../../engine/registration/registrationRecord"
import type { RegistrationStore } from "../../engine/registration/registrations"
import type { ReadonlyStore } from "../../engine/store/store"
import type { RegistrationClose } from "../../oxide/oxideRegistration"

/** The records a close writes, and the identity it retracts, in the session's scope. */
export interface RegistrationScope {
  registrations: Pick<RegistrationStore, "view" | "apply">
  namespace: { readonly prefix: string }
  database: Pick<Database, "write">
  identity: ReadonlyStore<IdentityView>
}

/**
 * The session's registrations. A session is handed out once they have loaded, so an unloaded
 * view is a read made too early.
 */
export function loadedRegistrations(
  registrations: Pick<RegistrationStore, "view">,
): readonly PendingRegistrationRecord[] {
  const { records, loaded, failed } = registrations.view.get()
  if (!loaded && !failed) throw new WalletError("wallet.notReady", "registrations not loaded")
  return records
}

/** The name is coming: an L1 deposit landed at the SIPA (funded) or the relayer already swept it. */
export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.fundedAt !== undefined || record.sweptAt !== undefined
}

/** Whether the identity presents this record's tag on this record's account. */
export const isIdentityRecord = (
  identity: WalletIdentity | null,
  record: PendingRegistrationRecord,
): identity is WalletIdentity =>
  identity?.handle === record.tag &&
  identity.address.toLowerCase() === record.l2Address.toLowerCase()

/**
 * A close the Registry, the claim server or a moved derivation decided. A lost name retracts the
 * identity that presents it, in the same write: a lost name is never shown as owned.
 */
export async function closeRegistration(
  session: RegistrationScope,
  record: PendingRegistrationRecord,
  event: RegistrationClose,
): Promise<void> {
  const lost = event.type === "replaced" || event.outcome !== "confirmed"
  const { registrations, namespace, database, identity } = session
  await database.write(async (w) => {
    await registrations.apply(record.sipaAddress, event, w.scoped(namespace.prefix))
    if (lost && isIdentityRecord(identity.get().value, record))
      stageIdentity(w, namespace.prefix, null)
  })
}
