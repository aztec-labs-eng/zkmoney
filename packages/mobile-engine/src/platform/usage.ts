import { createUsage, deviceBaseId, type Usage } from "@obsidion/front-core/headless"
import type { AppRelease } from "./host"

/**
 * The page's sends to zk.money's usage data and error reports, as the web wallet's: events the
 * person agreed to share, the identifier-free signup events, payment link events, and the reports
 * they send. Each names the app's platform, and its version and build as `version+build`. Nothing is
 * sent without the build's `url` (a development build) or the app's `release` (a plain browser).
 * The device's id is kept in `storage`, which a sign-out leaves.
 */
export function pageUsage(
  url: string | undefined,
  release: AppRelease | undefined,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): Usage {
  return createUsage({
    target: {
      url: release && url,
      platform: release?.platform ?? "",
      signupPlatform: release?.platform ?? "",
      appVersion: release ? `${release.version}+${release.build}` : "dev",
    },
    // The app has no demo mode: every account it opens is a real one.
    live: () => true,
    baseId: deviceBaseId({
      get: (key) => storage.getItem(key),
      set: (key, value) => storage.setItem(key, value),
    }),
  })
}
