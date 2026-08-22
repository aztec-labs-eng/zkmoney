// Deployed entry: EventBridge Scheduler invokes this hourly. One boot, one sync, then return —
// the execution environment freezes on return, so nothing may be left scheduled behind it.
// A failed sync rejects, which is what marks the invocation failed and leaves the change-gate
// fingerprint stale so the next hour retries.

import { bootJwkSync, type JwkSyncResult } from "./src/bootSync.js"
import { logger } from "./src/utils/logger.js"

// Only /tmp is writable under Lambda, and PXE opens an LMDB store at boot. The map is capped well
// under the function's ephemeral storage; one sync writes a few MB, and nothing survives the run
// anyway — an hourly schedule never reuses a warm environment.
const PXE_DATA_DIRECTORY = "/tmp/pxe"
const PXE_MAP_SIZE_KB = 1024 * 1024

export async function handler(): Promise<JwkSyncResult> {
  const sync = await bootJwkSync({
    dataDirectory: PXE_DATA_DIRECTORY,
    dataStoreMapSizeKb: PXE_MAP_SIZE_KB,
  })
  if (!sync) return { synced: {}, skipped: [] }

  const result = await sync()
  logger.log("JWK sync complete:", result)
  return result
}
