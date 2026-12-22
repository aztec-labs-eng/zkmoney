import { Router } from "express"

import { MINIMUM_VERSION_PATTERN } from "../appVersion.js"

const KEYS = { ios: "APP_MINIMUM_VERSION_IOS", android: "APP_MINIMUM_VERSION_ANDROID" } as const

export type MinimumVersions = Record<keyof typeof KEYS, string | null>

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

export function createMinimumVersionRouter(minimums: MinimumVersions): Router {
  const router = Router()
  router.get("/", (_req, res) => {
    res.set("cache-control", "no-store").json(minimums)
  })
  return router
}
