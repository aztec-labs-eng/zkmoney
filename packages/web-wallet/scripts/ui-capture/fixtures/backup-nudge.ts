import * as actual from "../../../src/features/backupPasskey/useBackupNudge"
import { isDemoMode } from "../../../src/dev/demoFlag"
export * from "../../../src/features/backupPasskey/useBackupNudge"

/** `?nudgeFixture=oneKey`: the session account has one passkey, so Accounts asks for a second. */
const oneKey = () =>
  isDemoMode() && new URLSearchParams(location.search).get("nudgeFixture") === "oneKey"

export const useBackupNudge: typeof actual.useBackupNudge = () => {
  const nudge = actual.useBackupNudge()
  return oneKey() ? "oneKey" : nudge
}

export const useHomeNudge: typeof actual.useHomeNudge = () => {
  const home = actual.useHomeNudge()
  return oneKey() ? { nudge: { kind: "oneKey", threshold: 0n }, dismiss: () => {} } : home
}
