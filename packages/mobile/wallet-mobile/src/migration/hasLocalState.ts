// Frozen-generation PXE store probe backing migration detection.
// File-presence only: op-sqlite allows ONE connection per DB name, and the exit
// runtime (plus the live PXE, pre-cutover) holds that connection — a COUNT(*) open
// here races with createStore and fails the exit with "Only one connection per database".
import RNFS from "react-native-fs"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import {
  generationStorePrefix,
  legacyStoreBaseName,
  prePrefixLineageVersion,
} from "@obsidion/front-core"
import { isMigrationCompleted } from "./migrationCompleted"
import { hasRestoreMarkerForVersion } from "./restoreMarker"

async function storeFileExists(dbName: string): Promise<boolean> {
  return RNFS.exists(`${RNFS.LibraryDirectoryPath}/${dbName}`)
}

/**
 * Does the frozen generation's on-device PXE store hold state worth migrating?
 * Two signals: a restore marker for the current account (a cache-cleared device
 * with no store file, reconstructed via restore login), or the prefixed store
 * file — then, for the pre-prefix lineage generation only, the unprefixed legacy
 * name (an alpha-era store adoption failed open on). File presence is a heuristic
 * (any populated store path reads as migratable); tighten to a note/balance query
 * once the v4 stack can decrypt notes without a second sqlite connection.
 *
 * `currentV5L2Address` is the logged-in v5 account, used for the per-account
 * completion check and the restore-marker lookup; omit it and detection is the
 * pure store-presence probe (unchanged for a device that never restored).
 */
export function makeHasLocalState(networkName: string, currentV5L2Address?: string) {
  return async (generation: GenerationManifestEntry): Promise<boolean> => {
    // Already migrated → stop prompting. Presence can't tell (the store keeps its
    // spent notes), so the persisted completion flag is the authoritative signal.
    if (currentV5L2Address && (await isMigrationCompleted(generation.version, currentV5L2Address)))
      return false
    if (
      currentV5L2Address &&
      (await hasRestoreMarkerForVersion(currentV5L2Address, generation.version))
    )
      return true
    const prefixed = `${generationStorePrefix(generation.version, networkName)}_pxe_data`
    if (await storeFileExists(prefixed)) return true
    if (generation.version !== prePrefixLineageVersion()) return false
    return storeFileExists(legacyStoreBaseName(networkName))
  }
}
