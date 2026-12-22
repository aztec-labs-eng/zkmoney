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

export async function abandonPendingRegistration(
  session: Pick<Session, "registrations" | "namespace" | "database" | "identity">,
  account?: string,
): Promise<boolean> {
  const records = loadedRegistrations(session.registrations)
  const record = account ? latestRegistration(records, account) : currentRegistration(records)
  if (!record) return true
  if (hasCustody(record)) return false
  const identity = session.identity.get().value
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
