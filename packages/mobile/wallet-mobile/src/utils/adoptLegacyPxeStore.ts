// One-time adoption of the pre-generation-prefix PXE store. Before prefixing,
// the store was `${network}_pxe_data`; a pre-upgrade user's funds live there.
// On the first boot after the upgrade, rename (never copy) those SQLite files
// to the pre-prefix lineage generation's prefix (prePrefixLineageVersion —
// the frozen generation post-cutover) so the store is adopted, not orphaned.
// No-op when the legacy files are gone or the target store already exists.

import RNFS from "react-native-fs"
import { logger } from "@/utils/logger"

// Main file LAST: its presence at the destination is the done-check, so a crash mid-adoption
// leaves it at the legacy name and the next boot resumes (already-moved sidecars are skipped).
const SQLITE_SUFFIXES = ["-wal", "-shm", ""]

export async function adoptLegacyPxeStore(
  networkName: string,
  generationPrefix: string,
): Promise<void> {
  const dir = RNFS.LibraryDirectoryPath
  // generationPrefix = `v{gen}_{network}` of the pre-prefix lineage. The rollup
  // address stays out of the filename — createStore's initStoreForRollup
  // already stamps it inside the store as the cross-rollup guard.
  const legacyBase = `${dir}/${networkName}_pxe_data`
  const prefixedBase = `${dir}/${generationPrefix}_pxe_data`

  try {
    // Prefixed store already present → adoption done (or fresh install).
    if (await RNFS.exists(prefixedBase)) return
    if (!(await RNFS.exists(legacyBase))) return

    for (const suffix of SQLITE_SUFFIXES) {
      const from = `${legacyBase}${suffix}`
      if (await RNFS.exists(from)) {
        await RNFS.moveFile(from, `${prefixedBase}${suffix}`)
      }
    }
    logger.log(
      `[adoptLegacyPxeStore] adopted ${networkName}_pxe_data → ${generationPrefix}_pxe_data`,
    )
  } catch (e) {
    // Fail open: a failed adoption must not brick boot — the store opens
    // fresh under the prefixed name and the legacy files stay recoverable.
    logger.warn("[adoptLegacyPxeStore] adoption failed, continuing:", e)
  }
}
