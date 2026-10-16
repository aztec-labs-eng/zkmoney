import * as actual from "../../../src/features/onboarding/nameAvailability"
import { fixtureState, pause } from "./control"
import { field } from "./data"
export * from "../../../src/features/onboarding/nameAvailability"

const STATUSES = ["available", "reserved", "blocked", "blocked-reserved", "unknown"] as const

/** `?nameFixture=<status>` answers the open availability probe; without it the probe is unknown. */
export const probeNameAvailability: typeof actual.probeNameAvailability = async (...args) => {
  if (!fixtureState()) return actual.probeNameAvailability(...args)
  const status = new URLSearchParams(location.search).get("nameFixture") ?? "unknown"
  if (!STATUSES.includes(status as (typeof STATUSES)[number])) {
    throw new Error(`Unknown name fixture: ${status}`)
  }
  return { status: status as actual.NameAvailability, grantValid: false, grantBound: false }
}

export const useNameAvailability: typeof actual.useNameAvailability = (handle, enabled, grantToken, probe) =>
  actual.useNameAvailability(handle, enabled, grantToken, fixtureState() ? probeNameAvailability : probe)

let draws = 0
export const drawTag: typeof actual.drawTag = async () => {
  if (!fixtureState()) return actual.drawTag()
  await pause(300)
  const tag = ["brisk-otter", "calm-koala", "bright-owl"][draws++ % 3]
  return {
    tag,
    nameHash: field("11") as `0x${string}`,
    grantToken: "ui-capture-drawn-grant",
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  }
}
