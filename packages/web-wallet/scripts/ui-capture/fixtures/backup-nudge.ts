import * as actual from "../../../../wallet-features/src/flows/backupPasskey/useBackupNudge"
import { useDemoMode } from "../../../src/dev/demoFlag"
export * from "../../../../wallet-features/src/flows/backupPasskey/useBackupNudge"

/** `?nudgeFixture=oneKey`: the session account has one passkey, so Accounts asks for a second. */
const oneKey = (demo: boolean) =>
  demo && new URLSearchParams(location.search).get("nudgeFixture") === "oneKey"

export const useBackupNudge: typeof actual.useBackupNudge = (session) => {
  const nudge = actual.useBackupNudge(session)
  return oneKey(useDemoMode().active()) ? "oneKey" : nudge
}

export const useHomeNudge: typeof actual.useHomeNudge = (session) => {
  const home = actual.useHomeNudge(session)
  return oneKey(useDemoMode().active())
    ? { nudge: { kind: "oneKey", threshold: 0n }, dismiss: () => {} }
    : home
}
