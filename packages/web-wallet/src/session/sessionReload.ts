import { bestEffort, readIdentity, stageIdentity, type Session } from "@obsidion/front-core"
import { reloadPage } from "../platform/storage/pageExit"
import { servesAnotherAccount } from "./currentSession"
import { activeNamespace } from "./session"
import { stillCommitted } from "./stillCommitted"

export function reloadIfSessionSwitched(
  session: Pick<Session, "database" | "device" | "auth" | "namespace" | "page">,
  l2Address: string,
): boolean {
  const cleared = bestEffort(
    "unknown",
    session.database.write(async (w) => {
      const { prefix } = activeNamespace(session.device)
      const identity = await readIdentity(w.scoped(prefix))
      if (identity && identity.address.toLowerCase() !== l2Address.toLowerCase())
        stageIdentity(w, prefix, null)
    }),
  )
  if (
    session.auth.recordsStale() ||
    servesAnotherAccount(session.page.current, session.device) ||
    (session.namespace.id !== null && !stillCommitted(session))
  ) {
    void cleared.then(reloadPage)
    return true
  }
  return false
}
