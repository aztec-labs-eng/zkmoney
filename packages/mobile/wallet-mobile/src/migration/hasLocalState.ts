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

async function storeFileExists(dbName: string): Promise<boolean> {
  return RNFS.exists(`${RNFS.LibraryDirectoryPath}/${dbName}`)
}

/**
 * Does the frozen generation's on-device PXE store hold state worth migrating?
 * Probes the prefixed store, then — for the pre-prefix lineage generation only —
 * the unprefixed legacy name (an alpha-era store adoption failed open on).
 * Presence heuristic (file exists), not a balance — any populated store path reads
 * as migratable; tighten to a note-container/balance query once the v4 stack can
 * decrypt notes without a second sqlite connection (U7).
 */
export function makeHasLocalState(networkName: string) {
  return async (generation: GenerationManifestEntry): Promise<boolean> => {
    // Already migrated → stop prompting. Presence can't tell (the store keeps its
    // spent notes), so the persisted completion flag is the authoritative signal.
    if (await isMigrationCompleted(generation.version)) return false
    const prefixed = `${generationStorePrefix(generation.version, networkName)}_pxe_data`
    if (await storeFileExists(prefixed)) return true
    if (generation.version !== prePrefixLineageVersion()) return false
    return storeFileExists(legacyStoreBaseName(networkName))
  }
}
