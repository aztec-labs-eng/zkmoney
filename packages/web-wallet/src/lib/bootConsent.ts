import { readDeviceState } from "../platform/storage/deviceKeys"
import { bindAnalyticsConsent } from "./analytics"

/** Binds the consent saved now: a boot failure is reported after the wallet database may close. */
export function bindSavedConsent(): void {
  const { analyticsConsent } = readDeviceState()
  bindAnalyticsConsent(() => analyticsConsent)
}
