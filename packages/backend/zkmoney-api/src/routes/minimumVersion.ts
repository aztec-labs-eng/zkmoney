import { Router } from "express"

import { MINIMUM_VERSION_PATTERN } from "../appVersion.js"

/** The SSM key that holds each platform's minimum. iOS and Android number their builds differently. */
const KEYS = { ios: "APP_MINIMUM_VERSION_IOS", android: "APP_MINIMUM_VERSION_ANDROID" } as const

/** Each platform's minimum, or null for none. */
export type MinimumVersions = Record<keyof typeof KEYS, string | null>

/**
 * Each platform's minimum, as this tier's SSM bundle set it at boot. An unset or malformed value is
 * null, which the app reads as no minimum: a typo must never block the app, nor stop the ingest
 * from booting.
 */
export function resolveMinimumVersions(env: NodeJS.ProcessEnv = process.env): MinimumVersions {
  const read = (key: string) => {
    const value = env[key]?.trim()
    if (!value) return null
    if (MINIMUM_VERSION_PATTERN.test(value)) return value
    console.warn(
      `[minimum-version] ${key} is ${JSON.stringify(value)}, not <major>.<minor>.<patch>[+<build>]; no minimum served`,
    )
    return null
  }
  return { ios: read(KEYS.ios), android: read(KEYS.android) }
}

/**
 * The mobile app's minimum versions, ungated: they hold nothing private, and the app reads them at
 * launch, before any account. `no-store`, so a lowered minimum reaches a phone on its next check.
 */
export function createMinimumVersionRouter(minimums: MinimumVersions): Router {
  const router = Router()
  router.get("/", (_req, res) => {
    res.set("cache-control", "no-store").json(minimums)
  })
  return router
}
