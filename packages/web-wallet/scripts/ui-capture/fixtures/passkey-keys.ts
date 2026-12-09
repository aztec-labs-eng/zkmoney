import * as actual from "@obsidion/front-core/headless"
import { BACKUP_OWNER, backupFixture } from "./backup-passkey"
export * from "@obsidion/front-core/headless"

/** The Passkeys sheet's identity read, answered from the open backup fixture: the account it resolves. */
export const resolveOxideIdentity: typeof actual.resolveOxideIdentity = async (...args) => {
  const fixture = backupFixture()
  if (!fixture) return actual.resolveOxideIdentity(...args)
  if (fixture.keys === "unverified") return { kind: "none" }
  return {
    kind: "verified",
    identity: { account: BACKUP_OWNER, nameHash: `0x${"0".repeat(64)}`, generations: [] },
  }
}
