import {
  createAccountRecord,
  memoryBackend,
  openDatabase,
  type AccountEvent,
  type Session,
} from "@obsidion/front-core"
import { openTestSession } from "./session"

export async function giveAccountRecord(
  event?: AccountEvent,
  session: Session = openTestSession(),
) {
  const record = createAccountRecord({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  if (event) await record.apply(event)
  Object.defineProperty(session, "accountRecord", { configurable: true, value: record })
  return record
}

export function recordingAccounts(seen: (event: AccountEvent) => unknown = () => {}) {
  const record = createAccountRecord({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const apply = record.apply
  record.apply = async (event) => {
    await seen(event)
    return apply(event)
  }
  return () => record
}
