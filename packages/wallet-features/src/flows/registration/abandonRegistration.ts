/** The user gives up on an open name claim. */
import {
  currentRegistration,
  isIdentityRecord,
  isTagPresentationPending,
  latestRegistration,
  loadedRegistrations,
  stageIdentity,
  type Session,
} from "@obsidion/front-core/headless"
import { hasCustody } from "../../registration/admission"

/**
 * The user gave up on the open claim. Closing the record is what reopens the tag surfaces: while
 * it stays open the deposit gate stays shut. The pending identity goes with it — the name may yet
 * land on chain, and a name the wallet no longer tracks must never be presented as owned.
 *
 * Refused (`false`) while the op may still land: a stamped attempt or a promoted hash means the
 * bundler could hold it, and closing the record would discard the only watcher for a name about to
 * become the user's. Those settle to confirmed or failed on their own, and both have a flow.
 */
export async function abandonPendingRegistration(
  session: Pick<Session, "registrations" | "namespace" | "database" | "identity">,
  account?: string,
): Promise<boolean> {
  const records = loadedRegistrations(session.registrations)
  const record = account ? latestRegistration(records, account) : currentRegistration(records)
  if (!record) return true
  if (hasCustody(record)) return false
  const identity = session.identity.get().value
  // A pending identity must never be presented as owned.
  const retract =
    (!account || isIdentityRecord(identity, record)) &&
    isTagPresentationPending(session.registrations, identity)
  const { registrations, namespace, database } = session
  await database.write(async (w) => {
    await registrations.apply(record.sipaAddress, { type: "abandoned" }, w.scoped(namespace.prefix))
    if (retract) stageIdentity(w, namespace.prefix, null)
  })
  return true
}
