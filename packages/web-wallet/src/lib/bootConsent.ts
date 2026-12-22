import type { ReadonlyStore } from "@obsidion/front-core"
import type { DeviceState } from "../platform/storage/deviceKeys"
import type { Analytics } from "./analytics"

export function bindSavedConsent(analytics: Analytics, device: ReadonlyStore<DeviceState>): void {
  const { analyticsConsent } = device.get()
  analytics.bindConsent(() => analyticsConsent)
}
